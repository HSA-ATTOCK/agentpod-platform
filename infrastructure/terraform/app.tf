# ---------------------------------------------------------------------------
# The app: one container image (ECR) on ECS Fargate behind an HTTPS load balancer.
# Secrets live in AWS Secrets Manager (filled in by you; never in Terraform state as values).
# ---------------------------------------------------------------------------

data "aws_vpc" "default" {
  default = true
}

# Only AWS's own default subnet in each zone (one per zone; the load balancer refuses two in the
# same zone, and extra subnets in an older account may be private). Fargate doesn't run in use1-az3.
data "aws_subnets" "all_default" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
  filter {
    name   = "default-for-az"
    values = ["true"]
  }
}

data "aws_subnet" "default" {
  for_each = toset(data.aws_subnets.all_default.ids)
  id       = each.value
}

locals {
  subnet_ids = sort([for s in data.aws_subnet.default : s.id if !contains(var.excluded_az_ids, s.availability_zone_id)])
}

resource "aws_ecr_repository" "app" {
  name                 = "baba-${var.environment}"
  image_tag_mutability = "MUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }
}

resource "aws_ecr_lifecycle_policy" "app" {
  repository = aws_ecr_repository.app.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Keep the last 20 images"
      selection    = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 20 }
      action       = { type = "expire" }
    }]
  })
}

resource "aws_cloudwatch_log_group" "app" {
  name              = "/baba/${var.environment}"
  retention_in_days = 30
}

# One JSON secret with every server setting (SUPABASE_SECRET_KEY, ANTHROPIC_API_KEY, …).
# After `terraform apply`, put the values in it (AWS console or CLI), then deploy.
resource "aws_secretsmanager_secret" "app" {
  name                    = "baba/${var.environment}/app"
  recovery_window_in_days = 7
}

locals {
  # Server settings read from the secret. Every key listed here MUST exist in the secret's
  # JSON, or the container won't start. Optional ones go in var.optional_secret_keys only
  # once you've added them to the secret.
  required_secret_keys = [
    "SUPABASE_SECRET_KEY",
    "ANTHROPIC_API_KEY",
    "BABA_AGENT_ID",
    "BABA_ENVIRONMENT_ID",
    "INTEGRATIONS_ENCRYPTION_KEY",
    "GMAIL_USER",
    "GMAIL_APP_PASSWORD",
  ]
  secret_keys = distinct(concat(local.required_secret_keys, var.optional_secret_keys))

  # Without a domain the app runs behind CloudFront's own https://<id>.cloudfront.net address,
  # and live customer websites (which need a domain) are switched off.
  has_domain       = var.app_domain != ""
  has_sites_domain = var.sites_domain != ""
  app_url          = local.has_domain ? "https://${var.app_domain}" : "https://${aws_cloudfront_distribution.app[0].domain_name}"
  # Previews always run on AWS (CloudFront's own address); live websites need a sites domain
  sites_env = concat([
    { name = "SITES_S3_BUCKET", value = aws_s3_bucket.sites.bucket },
    { name = "SITES_CLOUDFRONT_DISTRIBUTION_ID", value = aws_cloudfront_distribution.sites.id },
    { name = "SITES_PREVIEW_URL", value = "https://${aws_cloudfront_distribution.sites.domain_name}" },
    ], local.has_sites_domain ? [
    { name = "SITES_PUBLIC_DOMAIN", value = var.sites_domain },
    { name = "SITES_OAC_ID", value = aws_cloudfront_origin_access_control.sites.id },
  ] : [])
}

resource "aws_ecs_cluster" "main" {
  name = "baba-${var.environment}"
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

data "aws_iam_policy_document" "ecs_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

# Used by ECS to pull the image, write logs and read the secret
resource "aws_iam_role" "execution" {
  name               = "baba-${var.environment}-execution"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy_attachment" "execution" {
  role       = aws_iam_role.execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "execution_secret" {
  name = "read-app-secret"
  role = aws_iam_role.execution.id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = aws_secretsmanager_secret.app.arn }]
  })
}

# The app's own identity: only publishing websites (no keys needed in the container)
resource "aws_iam_role" "task" {
  name               = "baba-${var.environment}-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_assume.json
}

resource "aws_iam_role_policy_attachment" "task_publish_sites" {
  role       = aws_iam_role.task.name
  policy_arn = aws_iam_policy.publish_sites.arn
}

resource "aws_ecs_task_definition" "app" {
  family                   = "baba-${var.environment}"
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.cpu
  memory                   = var.memory
  execution_role_arn       = aws_iam_role.execution.arn
  task_role_arn            = aws_iam_role.task.arn
  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }
  container_definitions = jsonencode([{
    name                   = "web"
    image                  = "${aws_ecr_repository.app.repository_url}:${var.image_tag}"
    essential              = true
    portMappings           = [{ containerPort = 3000, protocol = "tcp" }]
    readonlyRootFilesystem = false
    environment = concat([
      { name = "NODE_ENV", value = "production" },
      { name = "NEXT_PUBLIC_SITE_URL", value = local.app_url },
      { name = "BABA_ALLOW_PUBLIC", value = "true" },
      { name = "AWS_REGION", value = var.region },
      # Proxies in front of the app that add to X-Forwarded-For (CloudFront + load balancer, or just
      # the load balancer with a domain): the app reads the visitor's real address from that position.
      # Trustworthy because the load balancer only accepts CloudFront when there's no domain.
      { name = "TRUSTED_PROXY_HOPS", value = local.has_domain ? "1" : "2" },
    ], local.sites_env)
    secrets = [for k in local.secret_keys : { name = k, valueFrom = "${aws_secretsmanager_secret.app.arn}:${k}::" }]
    logConfiguration = {
      logDriver = "awslogs"
      options = {
        awslogs-group         = aws_cloudwatch_log_group.app.name
        awslogs-region        = var.region
        awslogs-stream-prefix = "web"
      }
    }
  }])
}

# CloudFront's own addresses (kept up to date by AWS)
data "aws_ec2_managed_prefix_list" "cloudfront" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

# With a domain, visitors reach the load balancer directly (HTTPS, and HTTP that redirects).
# Without one, only CloudFront may reach it: nobody can skip CloudFront (and its protections)
# by finding the load balancer's own address.
resource "aws_security_group" "alb" {
  name   = "baba-${var.environment}-alb"
  vpc_id = data.aws_vpc.default.id
  dynamic "ingress" {
    for_each = local.has_domain ? [443, 80] : []
    content {
      from_port   = ingress.value
      to_port     = ingress.value
      protocol    = "tcp"
      cidr_blocks = ["0.0.0.0/0"]
    }
  }
  dynamic "ingress" {
    for_each = local.has_domain ? [] : [80]
    content {
      description     = "CloudFront only"
      from_port       = ingress.value
      to_port         = ingress.value
      protocol        = "tcp"
      prefix_list_ids = [data.aws_ec2_managed_prefix_list.cloudfront.id]
    }
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

# Containers only accept traffic from the load balancer
resource "aws_security_group" "app" {
  name   = "baba-${var.environment}-app"
  vpc_id = data.aws_vpc.default.id
  ingress {
    from_port       = 3000
    to_port         = 3000
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_lb" "app" {
  name               = "baba-${var.environment}"
  load_balancer_type = "application"
  security_groups    = [aws_security_group.alb.id]
  subnets            = local.subnet_ids
  # Long Baba tasks stream for minutes
  idle_timeout = 900
}

resource "aws_lb_target_group" "app" {
  name        = "baba-${var.environment}"
  port        = 3000
  protocol    = "HTTP"
  target_type = "ip"
  vpc_id      = data.aws_vpc.default.id
  health_check {
    path                = "/api/health"
    matcher             = "200"
    interval            = 30
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
  deregistration_delay = 60
}

resource "aws_acm_certificate" "app" {
  count             = local.has_domain ? 1 : 0
  domain_name       = var.app_domain
  validation_method = "DNS"
  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "app_cert_validation" {
  for_each = !local.has_domain || var.route53_zone_id == "" ? {} : {
    for o in aws_acm_certificate.app[0].domain_validation_options : o.domain_name => o
  }
  zone_id = var.route53_zone_id
  name    = each.value.resource_record_name
  type    = each.value.resource_record_type
  records = [each.value.resource_record_value]
  ttl     = 300
}

resource "aws_acm_certificate_validation" "app" {
  count                   = local.has_domain && var.route53_zone_id != "" ? 1 : 0
  certificate_arn         = aws_acm_certificate.app[0].arn
  validation_record_fqdns = [for r in aws_route53_record.app_cert_validation : r.fqdn]
}

resource "aws_lb_listener" "https" {
  count             = local.has_domain ? 1 : 0
  load_balancer_arn = aws_lb.app.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.route53_zone_id == "" ? aws_acm_certificate.app[0].arn : aws_acm_certificate_validation.app[0].certificate_arn
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}

resource "aws_lb_listener" "http" {
  count             = local.has_domain ? 1 : 0
  load_balancer_arn = aws_lb.app.arn
  port              = 80
  protocol          = "HTTP"
  default_action {
    type = "redirect"
    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_ecs_service" "app" {
  name            = "web"
  cluster         = aws_ecs_cluster.main.id
  task_definition = aws_ecs_task_definition.app.arn
  desired_count   = var.desired_count
  launch_type     = "FARGATE"
  network_configuration {
    subnets          = local.subnet_ids
    security_groups  = [aws_security_group.app.id]
    assign_public_ip = true
  }
  load_balancer {
    target_group_arn = aws_lb_target_group.app.arn
    container_name   = "web"
    container_port   = 3000
  }
  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }
  depends_on = [aws_lb_listener.https, aws_lb_listener_rule.from_cloudfront]
}

resource "aws_route53_record" "app" {
  count   = local.has_domain && var.route53_zone_id != "" ? 1 : 0
  zone_id = var.route53_zone_id
  name    = var.app_domain
  type    = "A"
  alias {
    name                   = aws_lb.app.dns_name
    zone_id                = aws_lb.app.zone_id
    evaluate_target_health = true
  }
}

# --- No domain yet: CloudFront gives the app a free https://<id>.cloudfront.net address ---
# CloudFront talks to the load balancer over plain HTTP on port 80 (inside AWS's network edge);
# visitors always get HTTPS. Add a domain later and run the setup again to switch to the normal setup.

# A secret only CloudFront knows: it adds it to every request, and the load balancer turns away
# anything without it (a second lock on top of the CloudFront-only network rule above, since
# other people's CloudFront distributions use the same addresses)
resource "random_password" "origin_verify" {
  count   = local.has_domain ? 0 : 1
  length  = 48
  special = false
}

resource "aws_lb_listener" "cloudfront" {
  count             = local.has_domain ? 0 : 1
  load_balancer_arn = aws_lb.app.arn
  port              = 80
  protocol          = "HTTP"
  default_action {
    type = "fixed-response"
    fixed_response {
      content_type = "text/plain"
      message_body = "Forbidden"
      status_code  = "403"
    }
  }
  # Only switch to "turn away" once CloudFront is sending the secret (no gap where the site is down)
  depends_on = [aws_cloudfront_distribution.app]
}

resource "aws_lb_listener_rule" "from_cloudfront" {
  count        = local.has_domain ? 0 : 1
  listener_arn = aws_lb_listener.cloudfront[0].arn
  priority     = 1
  condition {
    http_header {
      http_header_name = "X-Origin-Verify"
      values           = [random_password.origin_verify[0].result]
    }
  }
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}

resource "aws_cloudfront_distribution" "app" {
  count           = local.has_domain ? 0 : 1
  enabled         = true
  is_ipv6_enabled = true
  comment         = "Baba app (${var.environment}), until a domain is added"
  price_class     = "PriceClass_100"

  origin {
    domain_name = aws_lb.app.dns_name
    origin_id   = "app-lb"
    custom_header {
      name  = "X-Origin-Verify"
      value = random_password.origin_verify[0].result
    }
    custom_origin_config {
      http_port                = 80
      https_port               = 443
      origin_protocol_policy   = "http-only"
      origin_ssl_protocols     = ["TLSv1.2"]
      origin_read_timeout      = 60 # the app sends a keep-alive every 15s while streaming
      origin_keepalive_timeout = 60
    }
  }

  default_cache_behavior {
    target_origin_id       = "app-lb"
    viewer_protocol_policy = "redirect-to-https"
    allowed_methods        = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods         = ["GET", "HEAD"]
    compress               = true
    # AWS managed policies: CachingDisabled, and AllViewer (passes cookies, headers and the query string)
    cache_policy_id          = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
    origin_request_policy_id = "216adef6-5c7f-47e4-b989-5492eafa07d3"
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}

# Alerts: the app is unhealthy, or it logs server errors
resource "aws_cloudwatch_metric_alarm" "unhealthy" {
  alarm_name          = "baba-${var.environment}-unhealthy"
  namespace           = "AWS/ApplicationELB"
  metric_name         = "UnHealthyHostCount"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 3
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  dimensions = {
    LoadBalancer = aws_lb.app.arn_suffix
    TargetGroup  = aws_lb_target_group.app.arn_suffix
  }
}

resource "aws_cloudwatch_log_metric_filter" "errors" {
  name           = "baba-${var.environment}-server-errors"
  log_group_name = aws_cloudwatch_log_group.app.name
  pattern        = "{ $.level = \"error\" }"
  metric_transformation {
    name      = "ServerErrors"
    namespace = "Baba"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "errors" {
  alarm_name          = "baba-${var.environment}-server-errors"
  namespace           = "Baba"
  metric_name         = "ServerErrors"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 10
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
}
