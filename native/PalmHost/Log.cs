namespace PalmHost;

internal static class Log
{
    internal static readonly string FilePath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PalmHost", "palmhost.log");

    private static readonly object Gate = new();

    internal static void Info(string message)
    {
        Write($"{DateTimeOffset.Now:O} {message}", toStdErr: false);
    }

    internal static void Error(Exception error)
    {
        Write($"{DateTimeOffset.Now:O} {error}", toStdErr: true);
    }

    private static void Write(string line, bool toStdErr)
    {
        if (toStdErr) Console.Error.WriteLine(line);
        else Console.WriteLine(line);

        lock (Gate)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
                File.AppendAllText(FilePath, line + Environment.NewLine);
            }
            catch (IOException failure) { Console.Error.WriteLine(failure.Message); }
            catch (UnauthorizedAccessException failure) { Console.Error.WriteLine(failure.Message); }
        }
    }
}
