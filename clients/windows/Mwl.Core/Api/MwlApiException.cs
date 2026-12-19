namespace Mwl.Core.Api;

public sealed class MwlApiException : Exception
{
    public int StatusCode { get; }
    public string ErrorCode { get; }

    public MwlApiException(int statusCode, string errorCode, string message)
        : base(message)
    {
        StatusCode = statusCode;
        ErrorCode = errorCode;
    }
}
