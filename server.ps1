# ==============================================================================
# Chinnazon Dynamic E-Commerce Server (PowerShell HttpListener + JSON DB)
# Serves static storefront + REST API for Auth, Products, Admin Audit/Edit, Orders
# ==============================================================================

param(
  [int]$Port = 8090
)

$ErrorActionPreference = 'Stop'
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DbPath = Join-Path $RootDir 'data\db.json'

$MimeTypes = @{
  '.html' = 'text/html; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.js'   = 'application/javascript; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.jpg'  = 'image/jpeg'
  '.jpeg' = 'image/jpeg'
  '.png'  = 'image/png'
  '.svg'  = 'image/svg+xml'
  '.webp' = 'image/webp'
  '.pdf'  = 'application/pdf'
}

# In-memory session store: token -> user object
$Sessions = @{}

function Load-Db {
  $raw = Get-Content -Path $DbPath -Raw -Encoding UTF8
  return $raw | ConvertFrom-Json
}

function Save-Db($db) {
  $json = $db | ConvertTo-Json -Depth 12
  [System.IO.File]::WriteAllText($DbPath, $json, [System.Text.UTF8Encoding]::new($false))
}

function Write-JsonResponse($res, [int]$StatusCode, [string]$Json) {
  try {
    $res.StatusCode = $StatusCode
    $res.ContentType = 'application/json; charset=utf-8'
    $res.Headers.Add('Cache-Control', 'no-store')
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Json)
    $res.ContentLength64 = $bytes.Length
    $res.OutputStream.Write($bytes, 0, $bytes.Length)
  }
  catch {
    # Ignore client-aborted / canceled connections
  }
  finally {
    try { $res.OutputStream.Close() } catch {}
  }
}

function Send-Json($res, [int]$StatusCode, $Payload) {
  $json = $Payload | ConvertTo-Json -Depth 12
  Write-JsonResponse $res $StatusCode $json
}

function Send-CollectionJson($res, [int]$StatusCode, [string]$Key, $Items) {
  $arr = @($Items | Where-Object { $null -ne $_ })
  $inner = if ($arr.Count -eq 0) {
    '[]'
  } elseif ($arr.Count -eq 1) {
    '[' + ($arr[0] | ConvertTo-Json -Depth 12) + ']'
  } else {
    $arr | ConvertTo-Json -Depth 12
  }
  $json = "{`"$Key`":$inner}"
  Write-JsonResponse $res $StatusCode $json
}

function Read-JsonBody($req) {
  $reader = New-Object System.IO.StreamReader($req.InputStream, [System.Text.Encoding]::UTF8)
  $body = $reader.ReadToEnd()
  $reader.Close()
  if ([string]::IsNullOrWhiteSpace($body)) { return $null }
  return $body | ConvertFrom-Json
}

function Get-AuthUser($req) {
  $token = $req.Headers['X-Auth-Token']
  if ([string]::IsNullOrWhiteSpace($token)) { return $null }
  if ($Sessions.ContainsKey($token)) {
    return $Sessions[$token]
  }
  return $null
}

function Add-AuditLog($db, $actor, $action, $targetId, $targetName, $details) {
  $entry = [PSCustomObject]@{
    id         = 'log-' + ([Guid]::NewGuid().ToString().Substring(0, 8))
    timestamp  = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    actor      = $actor
    action     = $action
    targetId   = $targetId
    targetName = $targetName
    details    = $details
  }
  $list = [System.Collections.ArrayList]@($db.auditLogs)
  $list.Insert(0, $entry)
  $db.auditLogs = @($list)
}

$Listener = New-Object System.Net.HttpListener
$Listener.Prefixes.Add("http://localhost:$Port/")
$Listener.Start()
Write-Output "Chinnazon dynamic server listening on http://localhost:$Port/"

try {
  while ($Listener.IsListening) {
    $ctx = $Listener.GetContext()
    $req = $ctx.Request
    $res = $ctx.Response
    $path = $req.Url.AbsolutePath
    $method = $req.HttpMethod.ToUpperInvariant()

    try {
      # ------------------- API ROUTES -------------------
      if ($path.StartsWith('/api/')) {
        $db = Load-Db
        $authUser = Get-AuthUser $req

        if ($path -eq '/api/health' -and $method -eq 'GET') {
          Send-Json $res 200 @{ ok = $true; name = 'Chinnazon API'; port = $Port }
          continue
        }

        if ($path -eq '/api/login' -and $method -eq 'POST') {
          $body = Read-JsonBody $req
          $email = ($body.email -as [string]).Trim().ToLowerInvariant()
          $pass = ($body.password -as [string])
          $matched = $db.users | Where-Object { $_.email.ToLowerInvariant() -eq $email -and $_.password -eq $pass } | Select-Object -First 1
          if (-not $matched) {
            Send-Json $res 401 @{ error = 'Invalid email or password.' }
            continue
          }
          $token = [Guid]::NewGuid().ToString('N')
          $safeUser = [PSCustomObject]@{
            id    = $matched.id
            name  = $matched.name
            email = $matched.email
            role  = $matched.role
          }
          $Sessions[$token] = $safeUser
          Send-Json $res 200 @{ token = $token; user = $safeUser }
          continue
        }

        if ($path -eq '/api/register' -and $method -eq 'POST') {
          $body = Read-JsonBody $req
          $name = ($body.name -as [string]).Trim()
          $email = ($body.email -as [string]).Trim().ToLowerInvariant()
          $pass = ($body.password -as [string])
          if ([string]::IsNullOrWhiteSpace($name) -or [string]::IsNullOrWhiteSpace($email) -or [string]::IsNullOrWhiteSpace($pass) -or $pass.Length -lt 4) {
            Send-Json $res 400 @{ error = 'Provide name, valid email, and password (min 4 chars).' }
            continue
          }
          $exists = $db.users | Where-Object { $_.email.ToLowerInvariant() -eq $email } | Select-Object -First 1
          if ($exists) {
            Send-Json $res 409 @{ error = 'An account with this email already exists.' }
            continue
          }
          $newUser = [PSCustomObject]@{
            id       = 'u-' + ([Guid]::NewGuid().ToString().Substring(0, 8))
            name     = $name
            email    = $email
            password = $pass
            role     = 'user'
            joinedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
          }
          $usersList = [System.Collections.ArrayList]@($db.users)
          [void]$usersList.Add($newUser)
          $db.users = @($usersList)
          Save-Db $db

          $token = [Guid]::NewGuid().ToString('N')
          $safeUser = [PSCustomObject]@{
            id    = $newUser.id
            name  = $newUser.name
            email = $newUser.email
            role  = $newUser.role
          }
          $Sessions[$token] = $safeUser
          Send-Json $res 201 @{ token = $token; user = $safeUser }
          continue
        }

        if ($path -eq '/api/products' -and $method -eq 'GET') {
          $visible = @($db.products | Where-Object {
            if ($authUser -and $authUser.role -eq 'admin') { $true }
            elseif ($authUser -and $_.ownerEmail -eq $authUser.email) { $true }
            else { $_.auditStatus -ne 'Rejected' }
          })
          Send-CollectionJson $res 200 'products' $visible
          continue
        }

        if ($path -eq '/api/products' -and $method -eq 'POST') {
          if (-not $authUser) {
            Send-Json $res 401 @{ error = 'Please sign in to launch a product.' }
            continue
          }
          $body = Read-JsonBody $req
          if (-not $body -or [string]::IsNullOrWhiteSpace($body.name) -or $null -eq $body.price) {
            Send-Json $res 400 @{ error = 'Product name and price are required.' }
            continue
          }
          $isAdmin = ($authUser.role -eq 'admin')
          $prodType = if ($body.type -eq 'Digital') { 'Digital' } else { 'Sports' }
          $defaultImg = if ($prodType -eq 'Digital') { 'assets/prod-digital-ui-kit.jpg' } else { 'assets/prod-running-shoes.jpg' }
          $img = if ([string]::IsNullOrWhiteSpace($body.image)) { $defaultImg } else { $body.image.Trim() }
          $origPrice = if ($body.originalPrice -and [double]$body.originalPrice -gt [double]$body.price) { [double]$body.originalPrice } else { [Math]::Round([double]$body.price * 1.25, 2) }

          $newProd = [PSCustomObject]@{
            id             = 'prod-' + ([Guid]::NewGuid().ToString().Substring(0, 6))
            name           = $body.name.Trim()
            type           = $prodType
            category       = if ([string]::IsNullOrWhiteSpace($body.category)) { if ($prodType -eq 'Digital') { 'Digital Downloads' } else { 'Sports Gear' } } else { $body.category.Trim() }
            price          = [Math]::Round([double]$body.price, 2)
            originalPrice  = $origPrice
            stock          = if ($prodType -eq 'Digital') { 999 } elseif ($null -ne $body.stock) { [int]$body.stock } else { 15 }
            rating         = 4.7
            reviewsCount   = 1
            image          = $img
            description    = if ([string]::IsNullOrWhiteSpace($body.description)) { 'Newly launched Chinnazon marketplace item.' } else { $body.description.Trim() }
            deliveryInfo   = if ($prodType -eq 'Digital') { 'Instant Digital Download' } else { 'Free Chinnazon Standard Delivery' }
            digitalFormat  = if ($prodType -eq 'Digital') { if ([string]::IsNullOrWhiteSpace($body.digitalFormat)) { 'ZIP / PDF Digital License' } else { $body.digitalFormat.Trim() } } else { '' }
            ownerEmail     = $authUser.email
            ownerName      = $authUser.name
            isUserLaunched = (-not $isAdmin)
            auditStatus    = if ($isAdmin) { 'Verified' } else { 'Pending Audit' }
            auditNote      = if ($isAdmin) { 'Launched by Admin' } else { 'Submitted by seller; awaiting Admin audit.' }
            lastEditedBy   = $authUser.email
            updatedAt      = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
          }

          $prodList = [System.Collections.ArrayList]@($db.products)
          $prodList.Insert(0, $newProd)
          $db.products = @($prodList)
          Add-AuditLog $db $authUser.email 'LAUNCHED_PRODUCT' $newProd.id $newProd.name "Launched $($newProd.type) product (`$$($newProd.price))."
          Save-Db $db
          Send-Json $res 201 @{ product = $newProd }
          continue
        }

        if ($path -match '^/api/products/([^/]+)$') {
          $prodId = $Matches[1]
          $targetIdx = -1
          for ($i = 0; $i -lt $db.products.Count; $i++) {
            if ($db.products[$i].id -eq $prodId) { $targetIdx = $i; break }
          }
          if ($targetIdx -lt 0) {
            Send-Json $res 404 @{ error = 'Product not found.' }
            continue
          }
          $existing = $db.products[$targetIdx]

          if ($method -eq 'PUT') {
            if (-not $authUser) {
              Send-Json $res 401 @{ error = 'Authentication required.' }
              continue
            }
            $isAdmin = ($authUser.role -eq 'admin')
            $isOwner = ($existing.ownerEmail -eq $authUser.email)
            if (-not $isAdmin -and -not $isOwner) {
              Send-Json $res 403 @{ error = 'Access denied: Only Admins or the product owner can edit this item.' }
              continue
            }

            $body = Read-JsonBody $req
            $oldName = $existing.name
            if (-not [string]::IsNullOrWhiteSpace($body.name)) { $existing.name = $body.name.Trim() }
            if ($body.type -in @('Sports', 'Digital')) { $existing.type = $body.type }
            if (-not [string]::IsNullOrWhiteSpace($body.category)) { $existing.category = $body.category.Trim() }
            if ($null -ne $body.price) { $existing.price = [Math]::Round([double]$body.price, 2) }
            if ($null -ne $body.originalPrice) { $existing.originalPrice = [Math]::Round([double]$body.originalPrice, 2) }
            if ($null -ne $body.stock) { $existing.stock = [int]$body.stock }
            if (-not [string]::IsNullOrWhiteSpace($body.image)) { $existing.image = $body.image.Trim() }
            if (-not [string]::IsNullOrWhiteSpace($body.description)) { $existing.description = $body.description.Trim() }
            if ($null -ne $body.digitalFormat) { $existing.digitalFormat = ($body.digitalFormat -as [string]).Trim() }
            if ($null -ne $body.deliveryInfo -and -not [string]::IsNullOrWhiteSpace($body.deliveryInfo)) { $existing.deliveryInfo = $body.deliveryInfo.Trim() }

            # Admin-only audit fields
            if ($isAdmin) {
              if ($body.auditStatus -in @('Verified', 'Pending Audit', 'Flagged', 'Rejected')) {
                $existing.auditStatus = $body.auditStatus
              }
              if ($null -ne $body.auditNote) {
                $existing.auditNote = ($body.auditNote -as [string]).Trim()
              }
            } else {
              # User edits re-trigger Pending Audit
              $existing.auditStatus = 'Pending Audit'
            }

            $existing.lastEditedBy = $authUser.email
            $existing.updatedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
            $db.products[$targetIdx] = $existing

            $actionName = if ($isAdmin) { 'ADMIN_EDITED_PRODUCT' } else { 'USER_EDITED_PRODUCT' }
            $detailMsg = if ($oldName -ne $existing.name) {
              "Renamed '$oldName' -> '$($existing.name)'; Status: $($existing.auditStatus); Price: `$$($existing.price)."
            } else {
              "Updated details; Status: $($existing.auditStatus); Price: `$$($existing.price)."
            }
            Add-AuditLog $db $authUser.email $actionName $existing.id $existing.name $detailMsg
            Save-Db $db
            Send-Json $res 200 @{ product = $existing }
            continue
          }

          if ($method -eq 'DELETE') {
            if (-not $authUser) {
              Send-Json $res 401 @{ error = 'Authentication required.' }
              continue
            }
            if ($authUser.role -ne 'admin' -and $existing.ownerEmail -ne $authUser.email) {
              Send-Json $res 403 @{ error = 'Access denied: Only Admins or the listing owner can delete this product.' }
              continue
            }
            $prodList = [System.Collections.ArrayList]@($db.products)
            $prodList.RemoveAt($targetIdx)
            $db.products = @($prodList)
            Add-AuditLog $db $authUser.email 'DELETED_PRODUCT' $existing.id $existing.name "Removed listing from Chinnazon."
            Save-Db $db
            Send-Json $res 200 @{ deleted = $true; id = $prodId }
            continue
          }
        }

        if ($path -eq '/api/orders' -and $method -eq 'GET') {
          if (-not $authUser) {
            Send-Json $res 401 @{ error = 'Sign in to view orders.' }
            continue
          }
          $orders = if ($authUser.role -eq 'admin') { @($db.orders) } else { @($db.orders | Where-Object { $_.buyerEmail -eq $authUser.email }) }
          Send-CollectionJson $res 200 'orders' $orders
          continue
        }

        if ($path -eq '/api/orders' -and $method -eq 'POST') {
          if (-not $authUser) {
            Send-Json $res 401 @{ error = 'Please sign in to complete checkout.' }
            continue
          }
          $body = Read-JsonBody $req
          if (-not $body -or -not $body.items -or $body.items.Count -eq 0) {
            Send-Json $res 400 @{ error = 'Your cart is empty.' }
            continue
          }
          $total = 0.0
          $orderItems = @()
          foreach ($ci in $body.items) {
            $prod = $db.products | Where-Object { $_.id -eq $ci.id } | Select-Object -First 1
            if ($prod) {
              $qty = [Math]::Max(1, [int]$ci.qty)
              $total += ([double]$prod.price * $qty)
              if ($prod.type -eq 'Sports' -and $prod.stock -ge $qty) {
                $prod.stock = $prod.stock - $qty
              }
              $orderItems += [PSCustomObject]@{
                id            = $prod.id
                name          = $prod.name
                type          = $prod.type
                price         = $prod.price
                qty           = $qty
                digitalFormat = $prod.digitalFormat
                licenseKey    = if ($prod.type -eq 'Digital') { 'CHZ-' + ([Guid]::NewGuid().ToString().Substring(0, 8).ToUpperInvariant()) } else { '' }
              }
            }
          }
          $newOrder = [PSCustomObject]@{
            id         = 'ORD-' + (Get-Random -Minimum 10000 -Maximum 99999)
            buyerEmail = $authUser.email
            buyerName  = $authUser.name
            items      = $orderItems
            total      = [Math]::Round($total, 2)
            createdAt  = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
          }
          $ordersList = [System.Collections.ArrayList]@($db.orders)
          $ordersList.Insert(0, $newOrder)
          $db.orders = @($ordersList)
          Add-AuditLog $db $authUser.email 'PLACED_ORDER' $newOrder.id $newOrder.id "Checkout completed (`$$($newOrder.total))."
          Save-Db $db
          Send-Json $res 201 @{ order = $newOrder }
          continue
        }

        if ($path -eq '/api/audit-logs' -and $method -eq 'GET') {
          if (-not $authUser -or $authUser.role -ne 'admin') {
            Send-Json $res 403 @{ error = 'Admin access required.' }
            continue
          }
          Send-CollectionJson $res 200 'auditLogs' @($db.auditLogs)
          continue
        }

        if ($path -eq '/api/users' -and $method -eq 'GET') {
          if (-not $authUser -or $authUser.role -ne 'admin') {
            Send-Json $res 403 @{ error = 'Admin access required.' }
            continue
          }
          $safeUsers = @($db.users | ForEach-Object {
            [PSCustomObject]@{ id = $_.id; name = $_.name; email = $_.email; role = $_.role; joinedAt = $_.joinedAt }
          })
          Send-CollectionJson $res 200 'users' $safeUsers
          continue
        }

        Send-Json $res 404 @{ error = "API route not found: $method $path" }
        continue
      }

      # ------------------- STATIC FILES -------------------
      $relPath = $path.TrimStart('/')
      if ([string]::IsNullOrEmpty($relPath)) { $relPath = 'index.html' }
      $filePath = Join-Path $RootDir ($relPath -replace '/', '\')
      if (-not (Test-Path $filePath -PathType Leaf)) {
        $res.StatusCode = 404
        $res.OutputStream.Close()
        continue
      }
      $ext = [System.IO.Path]::GetExtension($filePath).ToLowerInvariant()
      $res.ContentType = if ($MimeTypes.ContainsKey($ext)) { $MimeTypes[$ext] } else { 'application/octet-stream' }
      $bytes = [System.IO.File]::ReadAllBytes($filePath)
      $res.ContentLength64 = $bytes.Length
      $res.OutputStream.Write($bytes, 0, $bytes.Length)
      $res.OutputStream.Close()
    }
    catch {
      try { Send-Json $res 500 @{ error = $_.Exception.Message } } catch {}
    }
  }
}
finally {
  $Listener.Stop()
}
