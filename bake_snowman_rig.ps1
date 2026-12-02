$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$inputPath = Join-Path $PSScriptRoot 'snowman.glb'
$outputPath = Join-Path $PSScriptRoot 'snowman-rigged.glb'
$glb = [IO.File]::ReadAllBytes($inputPath)
$jsonLength = [BitConverter]::ToInt32($glb, 12)
$json = [Text.Encoding]::UTF8.GetString($glb, 20, $jsonLength).Trim([char]0, ' ')
$binaryHeaderOffset = 20 + $jsonLength
$binaryLength = [BitConverter]::ToInt32($glb, $binaryHeaderOffset)
$binaryOffset = $binaryHeaderOffset + 8
$binary = New-Object byte[] $binaryLength
[Array]::Copy($glb, $binaryOffset, $binary, 0, $binaryLength)
$gltf = $json | ConvertFrom-Json

function Get-AccessorOffset([int]$accessorIndex) {
  $accessor = $gltf.accessors[$accessorIndex]
  $view = $gltf.bufferViews[$accessor.bufferView]
  $accessorOffset = 0
  if ($null -ne $accessor.byteOffset) {
    $accessorOffset = [int]$accessor.byteOffset
  }
  return ([int]$view.byteOffset + $accessorOffset)
}

$vertexCount = [int]$gltf.accessors[0].count
$indexCount = [int]$gltf.accessors[3].count
$positionOffset = Get-AccessorOffset 0
$uvOffset = Get-AccessorOffset 2
$indexOffset = Get-AccessorOffset 3
$positions = New-Object 'single[]' ($vertexCount * 3)
$uvs = New-Object 'single[]' ($vertexCount * 2)
$indices = New-Object 'int[]' $indexCount
for ($i = 0; $i -lt $positions.Length; $i++) {
  $positions[$i] = [BitConverter]::ToSingle($binary, $positionOffset + 4 * $i)
}
for ($i = 0; $i -lt $uvs.Length; $i++) {
  $uvs[$i] = [BitConverter]::ToSingle($binary, $uvOffset + 4 * $i)
}
for ($i = 0; $i -lt $indexCount; $i++) {
  $indices[$i] = [BitConverter]::ToUInt16($binary, $indexOffset + 2 * $i)
}

$baseColorView = $gltf.bufferViews[$gltf.images[1].bufferView]
$baseColorBytes = New-Object byte[] $baseColorView.byteLength
[Array]::Copy(
  $binary,
  [int]$baseColorView.byteOffset,
  $baseColorBytes,
  0,
  $baseColorBytes.Length
)
$imageStream = New-Object IO.MemoryStream(,$baseColorBytes)
$baseColorImage = [Drawing.Bitmap]::FromStream($imageStream)
$parent = New-Object 'int[]' $vertexCount
$rank = New-Object 'byte[]' $vertexCount
for ($i = 0; $i -lt $vertexCount; $i++) {
  $parent[$i] = $i
}

function Find-Root([int]$vertexIndex) {
  $root = $vertexIndex
  while ($parent[$root] -ne $root) {
    $root = $parent[$root]
  }
  while ($parent[$vertexIndex] -ne $vertexIndex) {
    $next = $parent[$vertexIndex]
    $parent[$vertexIndex] = $root
    $vertexIndex = $next
  }
  return $root
}

function Join-Vertices([int]$first, [int]$second) {
  $firstRoot = Find-Root $first
  $secondRoot = Find-Root $second
  if ($firstRoot -eq $secondRoot) {
    return
  }
  if ($rank[$firstRoot] -lt $rank[$secondRoot]) {
    $parent[$firstRoot] = $secondRoot
  } elseif ($rank[$firstRoot] -gt $rank[$secondRoot]) {
    $parent[$secondRoot] = $firstRoot
  } else {
    $parent[$secondRoot] = $firstRoot
    $rank[$firstRoot]++
  }
}

for ($i = 0; $i -lt $indexCount; $i += 3) {
  Join-Vertices $indices[$i] $indices[$i + 1]
  Join-Vertices $indices[$i + 1] $indices[$i + 2]
}

$components = @{}
for ($i = 0; $i -lt $vertexCount; $i++) {
  $root = Find-Root $i
  if (!$components.ContainsKey($root)) {
    $components[$root] = @{count = 0; x = 0.0; y = 0.0; z = 0.0; warmTexels = 0}
  }
  $component = $components[$root]
  $component.count++
  $component.x += $positions[3 * $i]
  $component.y += $positions[3 * $i + 1]
  $component.z += $positions[3 * $i + 2]
  $textureX = [Math]::Min(
    $baseColorImage.Width - 1,
    [Math]::Max(0, [int]($uvs[2 * $i] * $baseColorImage.Width))
  )
  $textureY = [Math]::Min(
    $baseColorImage.Height - 1,
    [Math]::Max(0, [int]($uvs[2 * $i + 1] * $baseColorImage.Height))
  )
  $color = $baseColorImage.GetPixel($textureX, $textureY)
  if (
    $color.R -gt 80 -and
    (($color.R -gt $color.G * 1.25 -and $color.R -gt $color.B * 1.2) -or
      ($color.R -gt $color.G + 8 -and $color.G -gt $color.B + 8))
  ) {
    $component.warmTexels++
  }
}
$baseColorImage.Dispose()
$imageStream.Dispose()

$bodyParts = @(
  @{centerY = 0.34; radius = 0.34},
  @{centerY = 0.82; radius = 0.27},
  @{centerY = 1.20; radius = 0.22}
)
$componentParts = @{}
foreach ($entry in $components.GetEnumerator()) {
  $root = [int]$entry.Key
  $component = $entry.Value
  $x = $component.x / $component.count
  $y = $component.y / $component.count
  $z = $component.z / $component.count
  $isArm = [Math]::Abs($x) -gt 0.30 -and
    [Math]::Abs($z) -lt 0.14 -and
    $y -gt 0.55 -and
    $y -lt 1.30
  $isScarf = $y -gt 0.40 -and
    $y -lt 1.17 -and
    [Math]::Abs($x) -lt 0.30 -and
    $component.warmTexels / $component.count -gt 0.5
  $partIndex = 0
  $closestSurface = [double]::PositiveInfinity
  for ($candidateIndex = 0; $candidateIndex -lt $bodyParts.Count; $candidateIndex++) {
    $part = $bodyParts[$candidateIndex]
    $distance = [Math]::Sqrt(
      $x * $x +
      ($y - $part.centerY) * ($y - $part.centerY) +
      $z * $z
    )
    $surfaceDistance = [Math]::Abs($distance - $part.radius)
    if ($surfaceDistance -lt $closestSurface) {
      $closestSurface = $surfaceDistance
      $partIndex = $candidateIndex
    }
  }
  if ($isArm -or $isScarf) {
    $partIndex = 1
  }
  $componentParts[$root] = $partIndex
}

$partIndices = @{}
for ($partIndex = 0; $partIndex -lt 3; $partIndex++) {
  $partIndices[$partIndex] = New-Object 'System.Collections.Generic.List[System.UInt16]'
}
for ($i = 0; $i -lt $indexCount; $i += 3) {
  $first = $indices[$i]
  $partIndex = $componentParts[(Find-Root $first)]
  for ($corner = 0; $corner -lt 3; $corner++) {
    $null = $partIndices[$partIndex].Add([uint16]$indices[$i + $corner])
  }
}

$binaryStream = New-Object IO.MemoryStream
$binaryStream.Write($binary, 0, $binary.Length)
$binaryWriter = New-Object IO.BinaryWriter($binaryStream)
$allBufferViews = New-Object System.Collections.ArrayList
foreach ($view in $gltf.bufferViews) {
  $null = $allBufferViews.Add($view)
}
$allAccessors = New-Object System.Collections.ArrayList
foreach ($accessor in $gltf.accessors) {
  $null = $allAccessors.Add($accessor)
}
$newMeshes = New-Object System.Collections.ArrayList
$partNames = @('snowman_base', 'snowman_middle_body', 'snowman_head')
$indexAccessorIndices = @()

function Add-BufferView([byte[]]$data) {
  while (($script:binaryStream.Position % 4) -ne 0) {
    $script:binaryWriter.Write([byte]0)
  }
  $view = [PSCustomObject]@{
    buffer = 0
    byteOffset = [int]$script:binaryStream.Position
    byteLength = $data.Length
    target = 34963
  }
  $null = $script:allBufferViews.Add($view)
  $script:binaryWriter.Write($data)
  return ($script:allBufferViews.Count - 1)
}

for ($partIndex = 0; $partIndex -lt 3; $partIndex++) {
  $partIndexData = $partIndices[$partIndex]
  if ($partIndexData.Count -eq 0) {
    throw "The generated $($partNames[$partIndex]) part is empty."
  }
  $indexValues = $partIndexData.ToArray()
  $indexBytes = New-Object byte[] ($indexValues.Length * 2)
  [Buffer]::BlockCopy($indexValues, 0, $indexBytes, 0, $indexBytes.Length)
  $minimumIndex = [int]($indexValues | Measure-Object -Minimum).Minimum
  $maximumIndex = [int]($indexValues | Measure-Object -Maximum).Maximum
  $viewIndex = Add-BufferView $indexBytes
  $accessor = [PSCustomObject]@{
    bufferView = $viewIndex
    componentType = 5123
    count = $indexValues.Length
    type = 'SCALAR'
    min = @($minimumIndex)
    max = @($maximumIndex)
  }
  $accessorIndex = $allAccessors.Count
  $null = $allAccessors.Add($accessor)
  $indexAccessorIndices += $accessorIndex

  $attributes = [PSCustomObject][ordered]@{
    POSITION = 0
    NORMAL = 1
    TEXCOORD_0 = 2
  }
  $primitive = [PSCustomObject]@{
    attributes = $attributes
    indices = $accessorIndex
    material = [int]$gltf.meshes[0].primitives[0].material
  }
  $null = $newMeshes.Add([PSCustomObject]@{
    name = $partNames[$partIndex]
    primitives = @($primitive)
  })
}

while (($binaryStream.Position % 4) -ne 0) {
  $binaryWriter.Write([byte]0)
}
$gltf.bufferViews = $allBufferViews.ToArray()
$gltf.accessors = $allAccessors.ToArray()
$gltf.meshes = $newMeshes.ToArray()
$gltf.buffers[0].byteLength = [int]$binaryStream.Length

$gltf.nodes[0].name = 'snowman_base'
$gltf.nodes[0].mesh = 0
$gltf.nodes[0] | Add-Member -NotePropertyName children -NotePropertyValue @(2) -Force
$nodes = New-Object System.Collections.ArrayList
foreach ($node in $gltf.nodes) {
  $null = $nodes.Add($node)
}
$null = $nodes.Add([PSCustomObject]@{
  name = 'snowman_middle_pivot'
  translation = @(0, 0.82, 0)
  children = @(3, 4)
})
$null = $nodes.Add([PSCustomObject]@{
  name = 'snowman_middle_body'
  mesh = 1
  translation = @(0, -0.82, 0)
})
$null = $nodes.Add([PSCustomObject]@{
  name = 'snowman_head_pivot'
  translation = @(0, 0.38, 0)
  children = @(5)
})
$null = $nodes.Add([PSCustomObject]@{
  name = 'snowman_head'
  mesh = 2
  translation = @(0, -1.20, 0)
})
$gltf.nodes = $nodes.ToArray()

$jsonBytes = [Text.Encoding]::UTF8.GetBytes(($gltf | ConvertTo-Json -Depth 100 -Compress))
$paddedJsonLength = [int]([Math]::Ceiling($jsonBytes.Length / 4.0) * 4)
$paddedJson = New-Object byte[] $paddedJsonLength
[Array]::Copy($jsonBytes, $paddedJson, $jsonBytes.Length)
for ($i = $jsonBytes.Length; $i -lt $paddedJsonLength; $i++) {
  $paddedJson[$i] = 0x20
}
$binaryWriter.Flush()
$newBinary = $binaryStream.ToArray()
$totalLength = 12 + 8 + $paddedJson.Length + 8 + $newBinary.Length
$outputStream = New-Object IO.MemoryStream
$outputWriter = New-Object IO.BinaryWriter($outputStream)
$outputWriter.Write([uint32]0x46546C67)
$outputWriter.Write([uint32]2)
$outputWriter.Write([uint32]$totalLength)
$outputWriter.Write([uint32]$paddedJson.Length)
$outputWriter.Write([uint32]0x4E4F534A)
$outputWriter.Write($paddedJson)
$outputWriter.Write([uint32]$newBinary.Length)
$outputWriter.Write([uint32]0x004E4942)
$outputWriter.Write($newBinary)
[IO.File]::WriteAllBytes($outputPath, $outputStream.ToArray())

$outputWriter.Dispose()
$outputStream.Dispose()
$binaryWriter.Dispose()
$binaryStream.Dispose()
Write-Output "Wrote $outputPath"
