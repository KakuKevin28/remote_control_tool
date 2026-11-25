param([int]$Vk = 1)
Add-Type -MemberDefinition '[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int v);' -Name Keys -Namespace Win32
Write-Output ([Win32.Keys]::GetAsyncKeyState($Vk))
