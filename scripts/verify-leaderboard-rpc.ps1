param(
  [Parameter(Mandatory = $true)]
  [string]$SupabaseUrl,

  [Parameter(Mandatory = $true)]
  [string]$AnonKey
)

$ErrorActionPreference = 'Stop'
$baseUrl = $SupabaseUrl.TrimEnd('/')
$headers = @{
  'apikey'        = $AnonKey
  'Authorization' = "Bearer $AnonKey"
  'Content-Type'  = 'application/json; charset=utf-8'
}

$profileId = [guid]::NewGuid().ToString()
$validToken = -join ((1..32) | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) })
$wrongToken = -join ((1..32) | ForEach-Object { '{0:x}' -f (Get-Random -Maximum 16) })

function Invoke-RpcExpectFail {
  param(
    [string]$Label,
    [hashtable]$Payload,
    [string]$ExpectedFragment
  )
  $json = $Payload | ConvertTo-Json -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  try {
    Invoke-RestMethod -Method Post -Uri "$baseUrl/rest/v1/rpc/submit_leaderboard_score" -Headers $headers -Body $bytes | Out-Null
    throw "FAIL [$Label]: Expected RPC error '$ExpectedFragment' but request succeeded."
  } catch {
    $msg = $_.Exception.Message
    if ($_.ErrorDetails -and $_.ErrorDetails.Message) {
      $msg = $_.ErrorDetails.Message
    }
    if ($msg -notmatch [regex]::Escape($ExpectedFragment)) {
      throw "FAIL [$Label]: Expected '$ExpectedFragment', got: $msg"
    }
    Write-Host "PASS [$Label] -> rejected with '$ExpectedFragment'"
  }
}

function Invoke-RpcExpectSuccess {
  param(
    [string]$Label,
    [string]$RpcName,
    [hashtable]$Payload
  )
  $json = $Payload | ConvertTo-Json -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  $res = Invoke-RestMethod -Method Post -Uri "$baseUrl/rest/v1/rpc/$RpcName" -Headers $headers -Body $bytes
  Write-Host "PASS [$Label] -> $($res | ConvertTo-Json -Compress)"
  return $res
}

$baseValidPayload = @{
  p_profile_id           = $profileId
  p_write_token          = $validToken
  p_public_nickname      = 'صقر الدلتا #42'
  p_color_id             = 'red'
  p_avatar_shape         = 'rounded_square'
  p_completed_govs       = 0
  p_conquered_centers    = 0
  p_total_stars          = 0
  p_full_egypt_completed = $false
  p_full_egypt_capitals  = 0
  p_total_attempts       = 0
  p_daily_govs           = 0
  p_daily_centers        = 0
  p_daily_stars          = 0
  p_daily_attempts       = 0
}

try {
  # 1. Invalid / custom profane nickname must be rejected
  $badNick = $baseValidPayload.Clone()
  $badNick.p_public_nickname = 'custom profane text #42'
  Invoke-RpcExpectFail -Label 'Invalid nickname' -Payload $badNick -ExpectedFragment 'invalid_public_nickname'

  # 2. Impossible stats: completed_govs = 28
  $badGovs = $baseValidPayload.Clone()
  $badGovs.p_completed_govs = 28
  $badGovs.p_conquered_centers = 28
  $badGovs.p_total_attempts = 28
  Invoke-RpcExpectFail -Label 'Impossible govs=28' -Payload $badGovs -ExpectedFragment 'invalid_progress_stats'

  # 3. Impossible stats: total_stars = 99
  $badStars = $baseValidPayload.Clone()
  $badStars.p_total_stars = 99
  Invoke-RpcExpectFail -Label 'Impossible stars=99' -Payload $badStars -ExpectedFragment 'invalid_progress_stats'

  # 4. Inconsistent Full Egypt completion with only 5 capitals
  $badFullEgypt = $baseValidPayload.Clone()
  $badFullEgypt.p_full_egypt_completed = $true
  $badFullEgypt.p_full_egypt_capitals = 5
  $badFullEgypt.p_total_attempts = 1
  Invoke-RpcExpectFail -Label 'Inconsistent full Egypt capitals' -Payload $badFullEgypt -ExpectedFragment 'inconsistent_full_egypt_capitals'

  # 5. Inconsistent attempts (< completed_govs)
  $badAttempts = $baseValidPayload.Clone()
  $badAttempts.p_completed_govs = 5
  $badAttempts.p_conquered_centers = 5
  $badAttempts.p_total_attempts = 1
  Invoke-RpcExpectFail -Label 'Inconsistent attempts=1 for govs=5' -Payload $badAttempts -ExpectedFragment 'inconsistent_attempts_total'

  # 6. Valid first submit (0 govs)
  Invoke-RpcExpectSuccess -Label 'Valid initial submit' -RpcName 'submit_leaderboard_score' -Payload $baseValidPayload | Out-Null

  # 7. Valid small progression (0 -> 2 govs)
  $prog2 = $baseValidPayload.Clone()
  $prog2.p_completed_govs = 2
  $prog2.p_conquered_centers = 6
  $prog2.p_total_stars = 5
  $prog2.p_total_attempts = 3
  Invoke-RpcExpectSuccess -Label 'Valid +2 govs progression' -RpcName 'submit_leaderboard_score' -Payload $prog2 | Out-Null

  # 8. Wrong write_token must be rejected
  $wrongAuth = $prog2.Clone()
  $wrongAuth.p_write_token = $wrongToken
  Invoke-RpcExpectFail -Label 'Wrong write_token' -Payload $wrongAuth -ExpectedFragment 'unauthorized_profile_token'

  # 9. Non-monotonic decrease must be rejected
  $nonMono = $prog2.Clone()
  $nonMono.p_completed_govs = 1
  Invoke-RpcExpectFail -Label 'Non-monotonic progress decrease' -Payload $nonMono -ExpectedFragment 'non_monotonic_progress'

  # 10. Rapid +10 gov jump within same hour must hit rate limit
  $jump10 = $prog2.Clone()
  $jump10.p_completed_govs = 12
  $jump10.p_conquered_centers = 20
  $jump10.p_total_stars = 30
  $jump10.p_total_attempts = 15
  Invoke-RpcExpectFail -Label 'Hourly +10 gov jump rate limit' -Payload $jump10 -ExpectedFragment 'gov_rate_limit_exceeded'

  Write-Host 'All Supabase leaderboard RPC security checks passed.'
} finally {
  # Clean up synthetic test profile regardless of test outcome
  try {
    Invoke-RpcExpectSuccess -Label 'Cleanup test profile' -RpcName 'delete_leaderboard_profile' -Payload @{
      p_profile_id  = $profileId
      p_write_token = $validToken
    } | Out-Null
  } catch {
    Write-Warning "Cleanup failed for $profileId : $($_.Exception.Message)"
  }
}
