using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Mwl.Core.Auth;

namespace Mwl.Windows.Services;

public sealed class CredentialManagerTokenStore : ITokenStore
{
    private const string DefaultTargetName = "MWL.PrivateMusic.Session";
    private const int MaxCredentialBlobBytes = 2560; // CRED_MAX_CREDENTIAL_BLOB_SIZE
    private const int MaxChunks = 64;
    private const uint CredTypeGeneric = 1;
    private const uint CredPersistLocalMachine = 2;

    private readonly string _targetName;
    private readonly string _chunkPrefix;

    private sealed record ChunkManifest(int MwlChunks, int TotalBytes);

    public CredentialManagerTokenStore(string? profile = null)
    {
        var safeProfile = NormalizeProfile(profile);
        _targetName = safeProfile is null ? DefaultTargetName : $"{DefaultTargetName}.{safeProfile}";
        _chunkPrefix = $"{_targetName}#part";
    }

    public static string? NormalizeProfile(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var trimmed = raw.Trim();
        if (trimmed.Length is < 1 or > 32) return null;
        foreach (var ch in trimmed)
        {
            var valid = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch is '-' or '_';
            if (!valid) return null;
        }
        return trimmed;
    }

    public StoredSession? Load()
    {
        var raw = ReadBlob(_targetName);
        if (raw is null || raw.Length == 0)
        {
            return null;
        }

        byte[]? combined = null;
        try
        {
            var json = Encoding.UTF8.GetString(raw);
            if (json.Contains("\"MwlChunks\"", StringComparison.Ordinal))
            {
                var manifest = JsonSerializer.Deserialize<ChunkManifest>(json);
                if (manifest is null
                    || manifest.MwlChunks <= 0
                    || manifest.MwlChunks > MaxChunks
                    || manifest.TotalBytes <= 0
                    || manifest.TotalBytes > MaxChunks * MaxCredentialBlobBytes)
                {
                    return null;
                }

                combined = new byte[manifest.TotalBytes];
                var offset = 0;
                for (var i = 0; i < manifest.MwlChunks; i++)
                {
                    var part = ReadBlob($"{_chunkPrefix}{i}");
                    if (part is null)
                    {
                        return null;
                    }
                    try
                    {
                        if (offset + part.Length > combined.Length)
                        {
                            return null;
                        }
                        Buffer.BlockCopy(part, 0, combined, offset, part.Length);
                        offset += part.Length;
                    }
                    finally
                    {
                        CryptographicOperations.ZeroMemory(part);
                    }
                }
                if (offset != combined.Length) return null;
                json = Encoding.UTF8.GetString(combined);
            }

            return JsonSerializer.Deserialize<StoredSession>(json);
        }
        catch
        {
            return null;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(raw);
            if (combined is not null) CryptographicOperations.ZeroMemory(combined);
        }
    }

    public void Save(StoredSession session)
    {
        var json = JsonSerializer.Serialize(session);
        var bytes = Encoding.UTF8.GetBytes(json);
        try
        {
            if (bytes.Length <= MaxCredentialBlobBytes)
            {
                WriteBlob(_targetName, bytes, session.Username);
                DeleteChunks();
                return;
            }

            var chunkCount = (bytes.Length + MaxCredentialBlobBytes - 1) / MaxCredentialBlobBytes;
            if (chunkCount > MaxChunks)
            {
                throw new InvalidOperationException($"Session payload too large ({bytes.Length} bytes).");
            }

            for (var i = 0; i < chunkCount; i++)
            {
                var offset = i * MaxCredentialBlobBytes;
                var len = Math.Min(MaxCredentialBlobBytes, bytes.Length - offset);
                var slice = new byte[len];
                try
                {
                    Buffer.BlockCopy(bytes, offset, slice, 0, len);
                    WriteBlob($"{_chunkPrefix}{i}", slice, session.Username);
                }
                finally
                {
                    CryptographicOperations.ZeroMemory(slice);
                }
            }

            var manifestBytes = JsonSerializer.SerializeToUtf8Bytes(new ChunkManifest(chunkCount, bytes.Length));
            WriteBlob(_targetName, manifestBytes, session.Username);
            for (var i = chunkCount; i < MaxChunks; i++)
            {
                CredDeleteW($"{_chunkPrefix}{i}", CredTypeGeneric, 0);
            }
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
        }
    }

    public void Clear()
    {
        CredDeleteW(_targetName, CredTypeGeneric, 0);
        DeleteChunks();
    }

    private void DeleteChunks()
    {
        for (var i = 0; i < MaxChunks; i++)
        {
            if (!CredDeleteW($"{_chunkPrefix}{i}", CredTypeGeneric, 0))
            {
                break;
            }
        }
    }

    private static byte[]? ReadBlob(string target)
    {
        if (!CredReadW(target, CredTypeGeneric, 0, out var credPtr))
        {
            return null;
        }

        try
        {
            var cred = Marshal.PtrToStructure<NativeCredential>(credPtr);
            if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0)
            {
                return null;
            }

            var bytes = new byte[cred.CredentialBlobSize];
            Marshal.Copy(cred.CredentialBlob, bytes, 0, bytes.Length);
            return bytes;
        }
        catch
        {
            return null;
        }
        finally
        {
            CredFree(credPtr);
        }
    }

    private static void WriteBlob(string target, byte[] bytes, string userName)
    {
        var blobPtr = Marshal.AllocHGlobal(bytes.Length);
        try
        {
            Marshal.Copy(bytes, 0, blobPtr, bytes.Length);
            var cred = new NativeCredential
            {
                Type = CredTypeGeneric,
                TargetName = target,
                CredentialBlobSize = (uint)bytes.Length,
                CredentialBlob = blobPtr,
                Persist = CredPersistLocalMachine,
                UserName = userName,
            };

            if (!CredWriteW(ref cred, 0))
            {
                throw new InvalidOperationException($"CredWriteW failed with Win32 error {Marshal.GetLastWin32Error()}");
            }
        }
        finally
        {
            var zeros = new byte[bytes.Length];
            Marshal.Copy(zeros, 0, blobPtr, zeros.Length);
            Marshal.FreeHGlobal(blobPtr);
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NativeCredential
    {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string? Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string? TargetAlias;
        public string? UserName;
    }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CredWriteW(ref NativeCredential userCredential, uint flags);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CredReadW(string target, uint type, uint reservedFlag, out IntPtr credentialPtr);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CredDeleteW(string target, uint type, uint flags);

    [DllImport("advapi32.dll", SetLastError = false)]
    private static extern void CredFree(IntPtr cred);
}
