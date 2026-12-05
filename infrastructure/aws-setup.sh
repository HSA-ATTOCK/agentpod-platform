#!/usr/bin/env bash
# One-command AWS setup for Baba (docs/DEPLOYMENT_GUIDE.md, part C).
#   bash infrastructure/aws-setup.sh yourdomain.com
# Needs: an AWS login in this terminal (`aws configure`) and the domain's Route 53 hosted zone.
# Safe to run again: it reuses what already exists.
set -euo pipefail

DOMAIN="${1:-}"
REGION="us-east-1"
TF_VERSION="1.9.8"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TF_DIR="$ROOT/infrastructure/terraform"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }

[ -n "$DOMAIN" ] || fail "give your domain, e.g.  bash infrastructure/aws-setup.sh yourdomain.com"
DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%/}"; DOMAIN="${DOMAIN#app.}"

say "1/6 Tools"
if ! command -v aws >/dev/null; then
  curl -fsSL https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip -o /tmp/awscli.zip
  (cd /tmp && unzip -qo awscli.zip && sudo ./aws/install --update)
fi
if ! terraform version 2>/dev/null | grep -q "v$TF_VERSION"; then
  curl -fsSL "https://releases.hashicorp.com/terraform/${TF_VERSION}/terraform_${TF_VERSION}_linux_amd64.zip" -o /tmp/tf.zip
  sudo unzip -oq /tmp/tf.zip terraform -d /usr/local/bin
fi
aws --version; terraform version | head -1

say "2/6 AWS login"
export AWS_DEFAULT_REGION="$REGION" AWS_REGION="$REGION"
ACCOUNT="$(aws sts get-caller-identity --query Account --output text 2>/dev/null)" \
  || fail "this terminal isn't signed in to AWS. Run: aws configure   (region us-east-1), then run this again."
echo "AWS account $ACCOUNT"

say "3/6 Domain"
ZONE_ID="$(aws route53 list-hosted-zones-by-name --dns-name "$DOMAIN." --max-items 1 \
  --query "HostedZones[?Name=='$DOMAIN.'] | [0].Id" --output text | sed 's#/hostedzone/##')"
[ -n "$ZONE_ID" ] && [ "$ZONE_ID" != "None" ] \
  || fail "no Route 53 hosted zone for $DOMAIN. If you just bought it, wait until registration finishes (Route 53 → Registered domains) and try again."
echo "Hosted zone $ZONE_ID → Baba at app.$DOMAIN, websites at <name>.sites.$DOMAIN"

say "4/6 Storage for the setup's records"
BUCKET="baba-tfstate-$ACCOUNT"
if aws s3api head-bucket --bucket "$BUCKET" 2>/dev/null; then
  echo "Bucket $BUCKET already exists"
else
  aws s3api create-bucket --bucket "$BUCKET" >/dev/null
  echo "Created $BUCKET"
fi
aws s3api put-bucket-versioning --bucket "$BUCKET" --versioning-configuration Status=Enabled
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true

say "5/6 Settings file"
cd "$TF_DIR"
OIDC_EXISTS=false
aws iam list-open-id-connect-providers --query 'OpenIDConnectProviderList[].Arn' --output text \
  | grep -q "token.actions.githubusercontent.com" && OIDC_EXISTS=true
if [ -f terraform.tfvars ]; then
  echo "Keeping your existing terraform.tfvars"
else
  cat > terraform.tfvars <<EOF
region          = "$REGION"
environment     = "production"
app_domain      = "app.$DOMAIN"
sites_domain    = "sites.$DOMAIN"
route53_zone_id = "$ZONE_ID"
desired_count   = 1

optional_secret_keys = []

github_repository           = "HSA-ATTOCK/agentpod-platform"
create_github_oidc_provider = $([ "$OIDC_EXISTS" = true ] && echo false || echo true)
EOF
  echo "Wrote terraform.tfvars"
fi

say "6/6 Creating everything on AWS (10-20 minutes; type yes when asked)"
terraform init -input=false -reconfigure \
  -backend-config="bucket=$BUCKET" -backend-config="key=baba/production.tfstate" -backend-config="region=$REGION"
terraform apply

ROLE_ARN="$(terraform output -raw github_deploy_role_arn)"
SECRET_NAME="$(terraform output -raw app_secret_name)"

say "Done. GitHub settings"
if command -v gh >/dev/null && gh secret set AWS_DEPLOY_ROLE_ARN --body "$ROLE_ARN" 2>/dev/null; then
  terraform output -json github_variables | python3 -c 'import json,sys;[print(k,v) for k,v in json.load(sys.stdin).items()]' \
    | while read -r k v; do gh variable set "$k" --body "$v"; done
  echo "Saved AWS_DEPLOY_ROLE_ARN and the 4 deploy variables to GitHub."
  GH_DONE=true
else
  GH_DONE=false
  echo "Couldn't save to GitHub from here. Add them by hand (Settings → Secrets and variables → Actions):"
  echo "  Secret   AWS_DEPLOY_ROLE_ARN = $ROLE_ARN"
  terraform output -json github_variables | python3 -c 'import json,sys;[print(f"  Variable {k} = {v}") for k,v in json.load(sys.stdin).items()]'
fi

cat <<EOF

What's left:
  1. AWS console → Secrets Manager → $SECRET_NAME → Set secret value → Plaintext,
     paste the JSON with your 7 keys (docs/DEPLOYMENT_GUIDE.md, step C2).
  2. GitHub variables NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (from .env.local)$([ "$GH_DONE" = false ] && echo ", plus the ones above").
  3. GitHub → Actions → Deploy to AWS → Run workflow.
  4. Supabase redirect URL https://app.$DOMAIN/auth/callback and Google redirect
     https://app.$DOMAIN/api/integrations/google/callback. Then delete the setup access key in IAM.
EOF
