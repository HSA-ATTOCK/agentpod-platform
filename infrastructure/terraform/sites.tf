# ---------------------------------------------------------------------------
# Customer websites: private S3 bucket behind CloudFront.
# Live:    https://<slug>.<sites_domain>/about          -> s3://bucket/<slug>/about.html
# Preview: https://<distribution>.cloudfront.net/p/<slug>/about -> s3://bucket/p/<slug>/about.html
# ---------------------------------------------------------------------------

resource "aws_s3_bucket" "sites" {
  bucket_prefix = "baba-sites-${var.environment}-"
}

resource "aws_s3_bucket_public_access_block" "sites" {
  bucket                  = aws_s3_bucket.sites.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "sites" {
  bucket = aws_s3_bucket.sites.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "sites" {
  bucket = aws_s3_bucket.sites.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

# Previews expire 30 days after their last update (every update rewrites all their files)
resource "aws_s3_bucket_lifecycle_configuration" "sites" {
  bucket = aws_s3_bucket.sites.id
  rule {
    id     = "expire-previews"
    status = "Enabled"
    filter {
      prefix = "p/"
    }
    expiration {
      days = 30
    }
    noncurrent_version_expiration {
      noncurrent_days = 7
    }
  }
  rule {
    id     = "clean-old-versions"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 30
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

resource "aws_cloudfront_origin_access_control" "sites" {
  name                              = "baba-sites-${var.environment}"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

# Maps an address to a site's folder:
#   previews (CloudFront's own address): /p/acme123/about -> /p/acme123/about.html
#   live sites (subdomains):             acme123.sites.example.com/about -> /acme123/about.html
resource "aws_cloudfront_function" "site_router" {
  name    = "baba-site-router-${var.environment}"
  runtime = "cloudfront-js-2.0"
  publish = true
  code    = <<-JS
    function handler(event) {
      var request = event.request;
      var host = request.headers.host ? request.headers.host.value : "";
      var uri = request.uri;
      var site;
      if (uri === "/p/gone" && host.endsWith(".cloudfront.net")) {
        return {
          statusCode: 404,
          statusDescription: "Not Found",
          headers: { "content-type": { value: "text/html; charset=utf-8" }, "cache-control": { value: "no-store" } },
          body: { encoding: "text", data: "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>Page not found</title></head><body style=\"margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#f8fafc;color:#0f172a;text-align:center\"><main style=\"padding:24px;max-width:420px\"><h1 style=\"font-size:24px;margin:0 0 8px\">This page isn't here</h1><p style=\"margin:0;color:#475569\">The link may be wrong, or this website preview was switched off or has expired. Ask the person who shared it for a new link.</p></main></body></html>" }
        };
      }
      var preview = uri.match(/^\/p\/([a-z0-9]{16,40})(\/.*)?$/);
      if (preview && host.endsWith(".cloudfront.net")) {
        site = "p/" + preview[1];
        uri = preview[2] || "/";
      } else {
        site = host.split(".")[0];
        if (!/^[a-z0-9]{16,40}$/.test(site)) {
          return { statusCode: 404, statusDescription: "Not Found" };
        }
      }
      if (uri.endsWith("/")) {
        uri += "index.html";
      } else if (uri.split("/").pop().indexOf(".") === -1) {
        uri += ".html";
      }
      request.uri = "/" + site + uri;
      return request;
    }
  JS
}

# Previews: a page that doesn't exist goes to the site's own "page not found" page (Next.js makes 404.html),
# and when there's none (or the preview is gone), to a plain message instead of the storage's XML error.
# Live sites are left alone: their own domain setups decide what a missing page shows.
resource "aws_cloudfront_function" "preview_not_found" {
  name    = "baba-preview-not-found-${var.environment}"
  runtime = "cloudfront-js-2.0"
  publish = true
  code    = <<-JS
    function handler(event) {
      var response = event.response;
      var status = response.statusCode;
      if (status !== 403 && status !== 404) return response;
      var m = event.request.uri.match(/^\/p\/([a-z0-9]{16,40})(\/.*)?$/);
      if (!m) return response;
      var target = /^\/404(\.html)?$/.test(m[2] || "") ? "/p/gone" : "/p/" + m[1] + "/404";
      return {
        statusCode: 302,
        statusDescription: "Found",
        headers: { location: { value: target }, "cache-control": { value: "no-store" } }
      };
    }
  JS
}

resource "aws_acm_certificate" "sites" {
  count             = local.has_sites_domain ? 1 : 0
  provider          = aws.us_east_1
  domain_name       = "*.${var.sites_domain}"
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "sites_cert_validation" {
  for_each = !local.has_sites_domain || var.route53_zone_id == "" ? {} : {
    for o in aws_acm_certificate.sites[0].domain_validation_options : o.domain_name => o
  }
  zone_id = var.route53_zone_id
  name    = each.value.resource_record_name
  type    = each.value.resource_record_type
  records = [each.value.resource_record_value]
  ttl     = 300
}

resource "aws_acm_certificate_validation" "sites" {
  count                   = local.has_sites_domain && var.route53_zone_id != "" ? 1 : 0
  provider                = aws.us_east_1
  certificate_arn         = aws_acm_certificate.sites[0].arn
  validation_record_fqdns = [for r in aws_route53_record.sites_cert_validation : r.fqdn]
}

resource "aws_cloudfront_distribution" "sites" {
  enabled         = true
  is_ipv6_enabled = true
  comment         = "Baba live websites (${var.environment})"
  aliases         = local.has_sites_domain ? ["*.${var.sites_domain}"] : []
  price_class     = "PriceClass_100"

  origin {
    domain_name              = aws_s3_bucket.sites.bucket_regional_domain_name
    origin_id                = "sites-bucket"
    origin_access_control_id = aws_cloudfront_origin_access_control.sites.id
  }

  default_cache_behavior {
    target_origin_id       = "sites-bucket"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true
    # AWS managed policies: CachingOptimized, and SecurityHeadersPolicy
    cache_policy_id            = "658327ea-f89d-4fab-a63d-7e88639e58f6"
    response_headers_policy_id = "67f7725c-6f97-4210-82d7-5512b31e9d03"
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.site_router.arn
    }
  }

  # Previews: same routing, plus the preview's security headers
  ordered_cache_behavior {
    path_pattern               = "/p/*"
    target_origin_id           = "sites-bucket"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = "658327ea-f89d-4fab-a63d-7e88639e58f6"
    response_headers_policy_id = aws_cloudfront_response_headers_policy.previews.id
    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.site_router.arn
    }
    function_association {
      event_type   = "viewer-response"
      function_arn = aws_cloudfront_function.preview_not_found.arn
    }
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  # Without a sites domain it only has CloudFront's own address (live websites are off until then)
  viewer_certificate {
    cloudfront_default_certificate = !local.has_sites_domain
    acm_certificate_arn            = !local.has_sites_domain ? null : (var.route53_zone_id == "" ? aws_acm_certificate.sites[0].arn : aws_acm_certificate_validation.sites[0].certificate_arn)
    ssl_support_method             = local.has_sites_domain ? "sni-only" : null
    minimum_protocol_version       = local.has_sites_domain ? "TLSv1.2_2021" : "TLSv1"
  }
}

# Previews live on this distribution's own address, never Baba's, so they may keep their origin
# (allow-same-origin): carts, favourites and "dark mode remembered" can save in the browser like on
# the live site. Sites prefix their storage keys with their own name, as previews share the address.
# They may only send forms to Baba, can only fetch from their own address, and aren't indexed.
resource "aws_cloudfront_response_headers_policy" "previews" {
  name = "baba-previews-${var.environment}"
  cors_config {
    access_control_allow_credentials = false
    origin_override                  = true
    access_control_allow_headers {
      items = ["*"]
    }
    access_control_allow_methods {
      items = ["GET", "HEAD"]
    }
    access_control_allow_origins {
      items = ["*"]
    }
  }
  security_headers_config {
    content_security_policy {
      override                = true
      content_security_policy = "sandbox allow-scripts allow-same-origin allow-popups allow-modals allow-forms; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' data: blob: https:; connect-src 'self'; form-action ${local.app_url}; frame-ancestors 'self' ${local.app_url}; base-uri 'self'"
    }
    content_type_options {
      override = true
    }
    referrer_policy {
      override        = true
      referrer_policy = "no-referrer"
    }
    strict_transport_security {
      override                   = true
      access_control_max_age_sec = 31536000
    }
  }
  custom_headers_config {
    items {
      header   = "X-Robots-Tag"
      value    = "noindex, nofollow"
      override = true
    }
  }
}

# Only CloudFront may read the bucket
resource "aws_s3_bucket_policy" "sites" {
  bucket = aws_s3_bucket.sites.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.sites.arn}/*"
      # The shared distribution and the per-domain ones the app creates for customers' own domains
      Condition = { StringLike = { "AWS:SourceArn" = "arn:aws:cloudfront::${data.aws_caller_identity.current.account_id}:distribution/*" } }
    }]
  })
}

resource "aws_route53_record" "sites_wildcard" {
  count   = local.has_sites_domain && var.route53_zone_id != "" ? 1 : 0
  zone_id = var.route53_zone_id
  name    = "*.${var.sites_domain}"
  type    = "A"
  alias {
    name                   = aws_cloudfront_distribution.sites.domain_name
    zone_id                = aws_cloudfront_distribution.sites.hosted_zone_id
    evaluate_target_health = false
  }
}

# The app's permission to publish sites: write to the bucket and refresh CloudFront, nothing else
data "aws_iam_policy_document" "publish_sites" {
  statement {
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.sites.arn}/*"]
  }
  # Listing a preview's files, to remove the ones a new version no longer has
  statement {
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.sites.arn]
    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["p/*"]
    }
  }
  statement {
    actions   = ["cloudfront:CreateInvalidation", "cloudfront:GetDistribution"]
    resources = ["arn:aws:cloudfront::${data.aws_caller_identity.current.account_id}:distribution/*"]
  }
  # Customers' own domains: a certificate and a distribution per domain
  statement {
    actions   = ["cloudfront:CreateDistribution", "cloudfront:TagResource"]
    resources = ["*"]
  }
  statement {
    actions   = ["acm:RequestCertificate", "acm:DescribeCertificate", "acm:AddTagsToCertificate"]
    resources = ["*"]
  }
}

data "aws_caller_identity" "current" {}

resource "aws_iam_policy" "publish_sites" {
  name   = "baba-publish-sites-${var.environment}"
  policy = data.aws_iam_policy_document.publish_sites.json
}
