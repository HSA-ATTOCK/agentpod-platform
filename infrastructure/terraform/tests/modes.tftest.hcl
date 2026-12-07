# Offline checks with a fake AWS (no account needed): terraform init -backend=false && terraform test
# Covers the "no domain yet" setup (CloudFront address, live websites off) and the normal domain setup.
mock_provider "aws" {
  mock_resource "aws_iam_policy" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_iam_policy/x" } }
  mock_resource "aws_lb" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_lb/x" } }
  mock_resource "aws_lb_target_group" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_lb_target_group/x" } }
  mock_resource "aws_cloudfront_function" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_cloudfront_function/x" } }
  mock_resource "aws_iam_role" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_iam_role/x" } }
  mock_resource "aws_secretsmanager_secret" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_secretsmanager_secret/x" } }
  mock_resource "aws_s3_bucket" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_s3_bucket/x" } }
  mock_resource "aws_acm_certificate" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_acm_certificate/x" } }
  mock_resource "aws_iam_openid_connect_provider" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_iam_openid_connect_provider/x" } }
  mock_resource "aws_ecs_cluster" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_ecs_cluster/x" } }
  mock_resource "aws_ecs_task_definition" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_ecs_task_definition/x" } }
  mock_resource "aws_ecs_service" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_ecs_service/x" } }
  mock_resource "aws_cloudwatch_log_group" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_cloudwatch_log_group/x" } }
  mock_resource "aws_cloudfront_distribution" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_cloudfront_distribution/x" } }
  mock_resource "aws_ecr_repository" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_ecr_repository/x" } }
  mock_data "aws_iam_policy_document" { defaults = { json = "{}" } }
  mock_data "aws_caller_identity" { defaults = { account_id = "123456789012" } }
  mock_data "aws_subnets" { defaults = { ids = ["subnet-1", "subnet-2", "subnet-3"] } }
  mock_data "aws_subnet" { defaults = { availability_zone_id = "use1-az1" } }
  mock_data "aws_ec2_managed_prefix_list" { defaults = { id = "pl-3b927c52" } }
}
mock_provider "aws" {
  alias = "us_east_1"
  mock_resource "aws_iam_policy" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_iam_policy/x" } }
  mock_resource "aws_lb" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_lb/x" } }
  mock_resource "aws_lb_target_group" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_lb_target_group/x" } }
  mock_resource "aws_cloudfront_function" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_cloudfront_function/x" } }
  mock_resource "aws_iam_role" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_iam_role/x" } }
  mock_resource "aws_secretsmanager_secret" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_secretsmanager_secret/x" } }
  mock_resource "aws_s3_bucket" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_s3_bucket/x" } }
  mock_resource "aws_acm_certificate" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_acm_certificate/x" } }
  mock_resource "aws_iam_openid_connect_provider" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_iam_openid_connect_provider/x" } }
  mock_resource "aws_ecs_cluster" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_ecs_cluster/x" } }
  mock_resource "aws_ecs_task_definition" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_ecs_task_definition/x" } }
  mock_resource "aws_ecs_service" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_ecs_service/x" } }
  mock_resource "aws_cloudwatch_log_group" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_cloudwatch_log_group/x" } }
  mock_resource "aws_cloudfront_distribution" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_cloudfront_distribution/x" } }
  mock_resource "aws_ecr_repository" { defaults = { arn = "arn:aws:service:us-east-1:123456789012:aws_ecr_repository/x" } }
}
variables {
  region = "us-east-1"
}
run "no_domain" {
  command = apply
  override_data {
    target = data.aws_subnet.default["subnet-3"]
    values = { availability_zone_id = "use1-az3" }
  }
  variables {
    app_domain   = ""
    sites_domain = ""
  }
  assert {
    condition     = length(aws_cloudfront_distribution.app) == 1 && length(aws_lb_listener.cloudfront) == 1
    error_message = "CloudFront front door expected"
  }
  assert {
    condition     = length(aws_acm_certificate.app) == 0 && length(aws_lb_listener.https) == 0 && length(aws_lb_listener.http) == 0 && length(aws_acm_certificate.sites) == 0
    error_message = "no certificates or HTTPS listener without a domain"
  }
  assert {
    condition     = toset(aws_lb.app.subnets) == toset(["subnet-1", "subnet-2"])
    error_message = "use1-az3 (no Fargate) must be left out"
  }
  assert {
    condition     = length(aws_cloudfront_distribution.sites.aliases) == 0
    error_message = "sites distribution has no aliases"
  }
  assert {
    condition     = !strcontains(aws_ecs_task_definition.app.container_definitions, "SITES_PUBLIC_DOMAIN")
    error_message = "live websites must be off"
  }
  assert {
    condition     = length([for r in aws_security_group.alb.ingress : r if length(r.cidr_blocks) > 0]) == 0 && length(aws_security_group.alb.ingress) == 1
    error_message = "without a domain only CloudFront may reach the load balancer"
  }
  assert {
    condition     = aws_lb_listener.cloudfront[0].default_action[0].type == "fixed-response" && aws_lb_listener_rule.from_cloudfront[0].action[0].type == "forward"
    error_message = "requests without CloudFront's secret header must be turned away"
  }
  assert {
    condition     = one(aws_cloudfront_distribution.app[0].origin).custom_header == toset([{ name = "X-Origin-Verify", value = random_password.origin_verify[0].result }])
    error_message = "CloudFront must send the secret header"
  }
}
run "with_domain" {
  command = apply
  override_resource {
    target = aws_acm_certificate.app[0]
    values = { arn = "arn:aws:acm:us-east-1:123456789012:certificate/a", domain_validation_options = [{ domain_name = "app.mybiz.com", resource_record_name = "_a.app.mybiz.com", resource_record_type = "CNAME", resource_record_value = "_x.acm-validations.aws" }] }
  }
  override_resource {
    target = aws_acm_certificate.sites[0]
    values = { arn = "arn:aws:acm:us-east-1:123456789012:certificate/b", domain_validation_options = [{ domain_name = "*.sites.mybiz.com", resource_record_name = "_b.sites.mybiz.com", resource_record_type = "CNAME", resource_record_value = "_y.acm-validations.aws" }] }
  }
  variables {
    app_domain      = "app.mybiz.com"
    sites_domain    = "sites.mybiz.com"
    route53_zone_id = ""
  }
  assert {
    condition     = length(aws_cloudfront_distribution.app) == 0 && length(aws_lb_listener.https) == 1 && length(aws_lb_listener.http) == 1
    error_message = "normal HTTPS setup expected"
  }
  assert {
    condition     = output.app_url == "https://app.mybiz.com" && output.github_variables.APP_URL == "https://app.mybiz.com"
    error_message = "app url"
  }
  assert {
    condition     = strcontains(aws_ecs_task_definition.app.container_definitions, "SITES_PUBLIC_DOMAIN")
    error_message = "sites and DNS expected"
  }
  assert {
    condition     = length(aws_security_group.alb.ingress) == 2 && length(aws_lb_listener_rule.from_cloudfront) == 0
    error_message = "with a domain, visitors reach the load balancer directly on 443 and 80"
  }
}
