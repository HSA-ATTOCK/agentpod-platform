variable "region" {
  description = "AWS region for the app (e.g. eu-west-2)"
  type        = string
}

variable "environment" {
  description = "development, staging or production (separate state and resources for each)"
  type        = string
  default     = "production"
}

variable "app_domain" {
  description = "Where the app runs, e.g. app.example.com. Leave empty (no domain yet) to use CloudFront's own https://<id>.cloudfront.net address."
  type        = string
  default     = ""
}

variable "sites_domain" {
  description = "Parent domain for live customer websites, e.g. sites.example.com (each site gets <id>.sites.example.com). Empty: live websites are off."
  type        = string
  default     = ""
}

variable "route53_zone_id" {
  description = "Route 53 hosted zone for your domain. Leave empty to create the DNS records yourself (see outputs)."
  type        = string
  default     = ""
}

variable "image_tag" {
  description = "Tag of the image in ECR to run (pushed by the deploy workflow)"
  type        = string
  default     = "latest"
}

variable "desired_count" {
  description = "How many app containers to run (2+ for high availability; workflow runs are claimed safely)"
  type        = number
  default     = 1
}

variable "cpu" {
  type    = number
  default = 1024
}

variable "memory" {
  type    = number
  default = 2048
}

variable "optional_secret_keys" {
  description = "Optional server settings you've added to the app secret, e.g. [\"BABA_PROFILE\", \"GOOGLE_CLIENT_ID\", \"GOOGLE_CLIENT_SECRET\", \"STRIPE_SECRET_KEY\", \"STRIPE_WEBHOOK_SECRET\", \"OPENAI_API_KEY\", \"GEMINI_API_KEY\", \"VOYAGE_API_KEY\", \"ALERT_WEBHOOK_URL\", \"CRON_SECRET\", \"BABA_GITHUB_TOKEN\"]. Only list keys that exist in the secret."
  type        = list(string)
  default     = []
}

variable "github_repository" {
  description = "GitHub repository (owner/name) allowed to deploy through the 'Deploy to AWS' workflow"
  type        = string
  default     = "HSA-ATTOCK/agentpod-platform"
}

variable "create_github_oidc_provider" {
  description = "Create the account's GitHub sign-in provider. Set false if this AWS account already has one for token.actions.githubusercontent.com."
  type        = bool
  default     = true
}

variable "excluded_az_ids" {
  description = "Availability zone IDs to leave out (Fargate isn't offered in use1-az3)"
  type        = list(string)
  default     = ["use1-az3"]
}

variable "budget_monthly_usd" {
  description = "AWS bill alert: an amount in US dollars a month. You get an email when this month's AWS bill passes 80% or 100% of it, or is forecast to go over. Covers everything in this AWS account. 0 turns it off."
  type        = number
  default     = 0
  validation {
    condition     = var.budget_monthly_usd >= 0
    error_message = "The monthly amount for the AWS bill alert can't be negative."
  }
}

variable "budget_alert_emails" {
  description = "Who gets the AWS bill alert emails"
  type        = list(string)
  default     = []
  validation {
    condition     = alltrue([for e in var.budget_alert_emails : can(regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", e))])
    error_message = "Each AWS bill alert address must be an email address."
  }
}
