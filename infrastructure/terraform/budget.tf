# AWS bill alert (AWS Budgets, free for up to two budgets): an email when this month's AWS bill passes
# 80% or 100% of budget_monthly_usd, or AWS forecasts the month will go over. It covers everything in
# this AWS account, not just Baba. AWS updates the figures a few times a day, so an email can come some
# hours after the spending. The emails come from AWS Budgets and need no confirming.
resource "aws_budgets_budget" "monthly" {
  count        = var.budget_monthly_usd > 0 ? 1 : 0
  name         = "baba-${var.environment}-monthly-bill"
  budget_type  = "COST"
  limit_amount = tostring(var.budget_monthly_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  dynamic "notification" {
    for_each = [["ACTUAL", 80], ["ACTUAL", 100], ["FORECASTED", 100]]
    content {
      notification_type          = notification.value[0]
      threshold                  = notification.value[1]
      threshold_type             = "PERCENTAGE"
      comparison_operator        = "GREATER_THAN"
      subscriber_email_addresses = var.budget_alert_emails
    }
  }

  lifecycle {
    precondition {
      condition     = length(var.budget_alert_emails) > 0
      error_message = "The AWS bill alert needs an email address to send to (budget_alert_emails)."
    }
  }
}
