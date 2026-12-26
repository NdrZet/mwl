using Windows.Graphics.Imaging;
using Windows.Storage;
using Windows.UI;

namespace Mwl.Windows.Services;

public sealed record BackdropPalette(Color Top, Color Bottom, Color ControlSurface, Color Accent);

public static class CoverColorExtractor
{
    public static readonly BackdropPalette Default = new(
        Color.FromArgb(255, 34, 34, 40),
        Color.FromArgb(255, 18, 18, 22),
        Color.FromArgb(46, 255, 255, 255),
        Color.FromArgb(255, 100, 116, 139));

    public static async Task<BackdropPalette> ExtractAsync(string? localPath)
    {
        if (string.IsNullOrEmpty(localPath) || !File.Exists(localPath)) return Default;

        try
        {
            var file = await StorageFile.GetFileFromPathAsync(localPath).AsTask().ConfigureAwait(false);
            using var stream = await file.OpenReadAsync().AsTask().ConfigureAwait(false);
            var decoder = await BitmapDecoder.CreateAsync(stream).AsTask().ConfigureAwait(false);

            var transform = new BitmapTransform
            {
                ScaledWidth = 16,
                ScaledHeight = 16,
                InterpolationMode = BitmapInterpolationMode.Fant,
            };
            var pixelData = await decoder.GetPixelDataAsync(
                BitmapPixelFormat.Bgra8,
                BitmapAlphaMode.Ignore,
                transform,
                ExifOrientationMode.RespectExifOrientation,
                ColorManagementMode.DoNotColorManage).AsTask().ConfigureAwait(false);

            var bytes = pixelData.DetachPixelData();
            double sumR = 0, sumG = 0, sumB = 0, weightSum = 0;

            for (var i = 0; i + 3 < bytes.Length; i += 4)
            {
                var b = bytes[i] / 255.0;
                var g = bytes[i + 1] / 255.0;
                var r = bytes[i + 2] / 255.0;
                var max = Math.Max(r, Math.Max(g, b));
                var min = Math.Min(r, Math.Min(g, b));
                var lum = (max + min) * 0.5;
                var sat = max == min ? 0 : (max - min) / (lum > 0.5 ? 2.0 - max - min : max + min);

                // Bias toward colorful mid-tones so white borders or deep blacks don't dominate.
                var w = 0.05 + (sat * 1.4) + (1.0 - Math.Abs(lum - 0.45)) * 0.4;
                sumR += r * w;
                sumG += g * w;
                sumB += b * w;
                weightSum += w;
            }

            if (weightSum <= 0) return Default;

            var avgR = sumR / weightSum;
            var avgG = sumG / weightSum;
            var avgB = sumB / weightSum;
            var (h, s, _) = RgbToHsl(avgR, avgG, avgB);

            var top = HslToRgb(h, Math.Clamp(s * 0.9, 0.22, 0.58), 0.23);
            var bottom = HslToRgb(h, Math.Clamp(s * 0.85, 0.20, 0.54), 0.14);
            var accent = HslToRgb(h, Math.Clamp(s * 1.05, 0.28, 0.72), 0.52);
            var ctrl = Color.FromArgb(42, 255, 255, 255);
            return new BackdropPalette(top, bottom, ctrl, accent);
        }
        catch
        {
            return Default;
        }
    }

    private static (double H, double S, double L) RgbToHsl(double r, double g, double b)
    {
        var max = Math.Max(r, Math.Max(g, b));
        var min = Math.Min(r, Math.Min(g, b));
        var l = (max + min) * 0.5;
        if (Math.Abs(max - min) < 1e-6) return (0, 0, l);

        var d = max - min;
        var s = l > 0.5 ? d / (2.0 - max - min) : d / (max + min);
        double h;
        if (max == r) h = ((g - b) / d) + (g < b ? 6 : 0);
        else if (max == g) h = ((b - r) / d) + 2;
        else h = ((r - g) / d) + 4;
        return (h / 6.0, s, l);
    }

    private static Color HslToRgb(double h, double s, double l)
    {
        double r, g, b;
        if (s < 1e-6)
        {
            r = g = b = l;
        }
        else
        {
            var q = l < 0.5 ? l * (1 + s) : l + s - (l * s);
            var p = (2 * l) - q;
            r = HueToRgb(p, q, h + (1.0 / 3.0));
            g = HueToRgb(p, q, h);
            b = HueToRgb(p, q, h - (1.0 / 3.0));
        }

        return Color.FromArgb(
            255,
            (byte)Math.Clamp(Math.Round(r * 255), 0, 255),
            (byte)Math.Clamp(Math.Round(g * 255), 0, 255),
            (byte)Math.Clamp(Math.Round(b * 255), 0, 255));
    }

    private static double HueToRgb(double p, double q, double t)
    {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1.0 / 6.0) return p + ((q - p) * 6 * t);
        if (t < 1.0 / 2.0) return q;
        if (t < 2.0 / 3.0) return p + ((q - p) * ((2.0 / 3.0) - t) * 6);
        return p;
    }
}
