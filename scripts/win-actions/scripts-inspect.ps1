$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
try {
    $inputObject = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if (-not $inputObject.path -or -not [System.IO.Path]::IsPathRooted($inputObject.path)) { throw 'An absolute script path is required.' }
    $path = [System.IO.Path]::GetFullPath($inputObject.path)
    if ([System.IO.Path]::GetExtension($path) -ine '.ps1') { throw 'The file must be a PowerShell script (.ps1).' }
    $tokens = $null; $parseErrors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count) { throw "Parse error at line $($parseErrors[0].Extent.StartLineNumber): $($parseErrors[0].Message)" }
    $properties = [ordered]@{}; $required = @()
    foreach ($parameter in $ast.ParamBlock.Parameters) {
        $name = $parameter.Name.VariablePath.UserPath
        $type = $parameter.StaticType
        if ($type -eq [securestring] -or $type -eq [pscredential] -or $type.GetElementType() -eq [securestring] -or $type.GetElementType() -eq [pscredential]) { throw "Parameter $name uses $($type.Name), which cannot be adopted." }
        $property = [ordered]@{ type = 'string' }
        if ($type -in @([int], [long], [short])) { $property.type = 'integer' }
        elseif ($type -in @([double], [decimal], [float])) { $property.type = 'number' }
        elseif ($type -in @([bool], [System.Management.Automation.SwitchParameter])) { $property.type = 'boolean' }
        foreach ($attribute in $parameter.Attributes) {
            if ($attribute.TypeName.Name -eq 'ValidateSet') { $property.enum = @($attribute.PositionalArguments | ForEach-Object { $_.SafeGetValue() }) }
            if ($attribute.TypeName.Name -eq 'Parameter') {
                foreach ($argument in $attribute.NamedArguments) {
                    if ($argument.ArgumentName -eq 'Mandatory' -and ($argument.ExpressionOmitted -or $argument.Argument.SafeGetValue() -eq $true)) { $required += $name }
                }
            }
        }
        if ($parameter.DefaultValue) {
            try { $property.default = $parameter.DefaultValue.SafeGetValue() } catch { }
        }
        $properties[$name] = $property
    }
    $synopsis = ''
    foreach ($token in $tokens) {
        if ($token.Kind -eq 'Comment' -and $token.Text -match '(?is)\.SYNOPSIS\s*\r?\n\s*([^\r\n#]+)') { $synopsis = $Matches[1].Trim(); break }
    }
    $result = @{ name = [System.IO.Path]::GetFileNameWithoutExtension($path); synopsis = $synopsis; input = @{ type = 'object'; properties = $properties; required = $required } }
    @{ ok = $true; result = $result } | ConvertTo-Json -Depth 20 -Compress
} catch {
    @{ ok = $false; error = @{ code = 'SCRIPT_INSPECTION_FAILED'; message = $_.Exception.Message } } | ConvertTo-Json -Depth 20 -Compress
}
