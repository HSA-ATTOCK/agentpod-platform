output "ecr_repository_url" {
  description = "Push the app image here (the deploy workflow does it)"
  value       = aws_ecr_repository.app.repository_url
}

output "app_secret_name" {
  description = "Fill this Secrets Manager secret with your server settings (JSON) before the first deploy"
  value       = aws_secretsmanager_secret.app.name
}

output "load_balancer_dns" {
  description = "Point app_domain here (CNAME) if you don't use Route 53"
  value       = aws_lb.app.dns_name
}

output "sites_cloudfront_domain" {
  description = "Point *.sites_domain here (CNAME) if you don't use Route 53"
  value       = aws_cloudfront_distribution.sites.domain_name
}

output "certificate_dns_records" {
  description = "Without Route 53: add these CNAME records so AWS can issue the HTTPS certificates"
  value = flatten([
    for c in concat(aws_acm_certificate.app, aws_acm_certificate.sites) :
    [for o in c.domain_validation_options : { name = o.resource_record_name, value = o.resource_record_value }]
  ])
}

output "app_url" {
  description = "Where Baba is (your domain, or CloudFront's address until you add one)"
  value       = local.app_url
}

output "ecs_cluster" {
  value = aws_ecs_cluster.main.name
}

output "previews_url" {
  description = "Website previews are published here (SITES_PREVIEW_URL)"
  value       = "https://${aws_cloudfront_distribution.sites.domain_name}"
}

output "sites_bucket" {
  value = aws_s3_bucket.sites.bucket
}

output "sites_oac_id" {
  description = "SITES_OAC_ID for the app (customers' own domains), if you run the app outside this ECS setup"
  value       = aws_cloudfront_origin_access_control.sites.id
}

output "github_deploy_role_arn" {
  description = "Save as the GitHub repository secret AWS_DEPLOY_ROLE_ARN"
  value       = aws_iam_role.github_deploy.arn
}

output "github_variables" {
  description = "Add these as GitHub repository variables (Settings → Secrets and variables → Actions → Variables)"
  value = {
    AWS_REGION         = var.region
    ECR_REPOSITORY_URL = aws_ecr_repository.app.repository_url
    ECS_CLUSTER        = aws_ecs_cluster.main.name
    APP_URL            = local.app_url
  }
}

output "bill_alert" {
  description = "What the AWS bill alert does"
  value       = length(aws_budgets_budget.monthly) == 0 ? "Off." : format("Emails %s when the AWS bill passes 80%% or 100%% of $%v a month, or is forecast to go over.", join(", ", var.budget_alert_emails), var.budget_monthly_usd)
}
