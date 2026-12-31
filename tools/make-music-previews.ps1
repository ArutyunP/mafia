param(
  [Parameter(Mandatory = $true)][string]$Ffmpeg,
  [string]$SourceDirectory = (Join-Path $HOME 'Downloads'),
  [string]$OutputDirectory = (Join-Path $PSScriptRoot '../design/audio-previews')
)

$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$night = 'Музыка для мафии - 8.mp3'
$day = 'mafia_definitive_edition_06. Jesse Harlin - A Bit Of A Situation.mp3'
$vote = 'mafia_definitive_edition_02. Jesse Harlin - Who Runs This Town.mp3'
$classic = 'Музыка для Мафии - Трубы барабаны КЛАССИКА.mp3'

# Пробные точки монтажа для прослушивания.
$cuts = @(
  @{ Name='01-night'; Source=$night; Start=30; Length=40; Fade=2 },
  @{ Name='02-day'; Source=$day; Start=45; Length=50; Fade=2 },
  @{ Name='03-vote'; Source=$vote; Start=30; Length=30; Fade=1.5 },
  @{ Name='04-last-word'; Source=$night; Start=60; Length=25; Fade=2 },
  @{ Name='05-city-win'; Source=$day; Start=80; Length=20; Fade=1 },
  @{ Name='06-mafia-win'; Source=$vote; Start=90; Length=20; Fade=1 },
  @{ Name='07-intro'; Source=$classic; Start=0; Length=15; Fade=1 }
)
foreach ($cut in $cuts) {
  $source = Join-Path $SourceDirectory $cut.Source
  $target = Join-Path $OutputDirectory ($cut.Name + '.mp3')
  $fade = $cut.Fade.ToString([Globalization.CultureInfo]::InvariantCulture)
  $end = ($cut.Length - $cut.Fade).ToString([Globalization.CultureInfo]::InvariantCulture)
  $filter = "loudnorm=I=-18:TP=-2:LRA=9,afade=t=in:st=0:d=${fade},afade=t=out:st=${end}:d=${fade}"
  & $Ffmpeg -hide_banner -loglevel error -nostdin -y -ss $cut.Start -i $source -t $cut.Length -af $filter -ar 44100 -ac 2 -b:a 192k $target
  if ($LASTEXITCODE -ne 0) { throw "Ошибка обработки $source" }
  Write-Output $target
}
