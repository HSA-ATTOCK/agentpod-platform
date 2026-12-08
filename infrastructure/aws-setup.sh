#!/usr/bin/env bash
# One-command AWS setup for Baba (docs/DEPLOYMENT_GUIDE.md, part C).
#   bash infrastructure/aws-setup.sh                 (no domain yet: Baba gets a https://<id>.cloudfront.net address)
#   bash infrastructure/aws-setup.sh yourdomain.com  (with a domain bought in Route 53; run again to add one later)
# Needs: an AWS login in this terminal (`aws configure`).
# Safe to run again: it reuses what already exists.
set -euo pipefail

DOMAIN="${1:-}"
REGION="us-east-1"
TF_VERSION="1.9.8"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TF_DIR="$ROOT/infrastructure/terraform"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }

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
if [ -z "$DOMAIN" ]; then
  ZONE_ID=""; APP_DOMAIN=""; SITES_DOMAIN=""
  echo "No domain: Baba gets a free https://<id>.cloudfront.net address. Live customer websites stay off"
  echo "until you add a domain (run this again with it). Website previews still work."
else
  ZONE_ID="$(aws route53 list-hosted-zones-by-name --dns-name "$DOMAIN." --max-items 1 \
    --query "HostedZones[?Name=='$DOMAIN.'] | [0].Id" --output text | sed 's#/hostedzone/##')"
  [ -n "$ZONE_ID" ] && [ "$ZONE_ID" != "None" ] \
    || fail "no Route 53 hosted zone for $DOMAIN. If you just bought it, wait until registration finishes (Route 53 → Registered domains) and try again."
  APP_DOMAIN="app.$DOMAIN"; SITES_DOMAIN="sites.$DOMAIN"
  echo "Hosted zone $ZONE_ID → Baba at $APP_DOMAIN, websites at <name>.$SITES_DOMAIN"
fi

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
# Reads your keys from .env.local here in the Codespace; they go straight to AWS, nowhere else.
ENV_FILE="$ROOT/.env.local"
[ -f "$ENV_FILE" ] || fail "can't find .env.local in $ROOT (the app's settings file)."
REQUIRED="SUPABASE_SECRET_KEY ANTHROPIC_API_KEY BABA_AGENT_ID BABA_ENVIRONMENT_ID INTEGRATIONS_ENCRYPTION_KEY GMAIL_USER GMAIL_APP_PASSWORD"
OPTIONAL="BABA_PROFILE GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET EMAIL_FROM_NAME CONTACT_EMAIL STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET GEMINI_API_KEY OPENAI_API_KEY VOYAGE_API_KEY ALERT_WEBHOOK_URL ERROR_ALERT_EMAIL CRON_SECRET VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY VAPID_SUBJECT ANDROID_PACKAGE_NAME ANDROID_SHA256_FINGERPRINTS SENTRY_DSN BABA_GITHUB_TOKEN"
read_env() { # prints the value of $1 from .env.local (empty if missing)
  python3 - "$ENV_FILE" "$1" <<'PY'
import sys
path, name = sys.argv[1], sys.argv[2]
val = ""
for line in open(path, encoding="utf-8"):
    line = line.strip()
    if line.startswith("export "): line = line[7:]
    if not line or line.startswith("#") or "=" not in line: continue
    k, v = line.split("=", 1)
    if k.strip() != name: continue
    v = v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'": v = v[1:-1]
    elif " #" in v: v = v.split(" #", 1)[0].strip()
    val = v
print(val, end="")
PY
}
# Phone / computer notifications need a key pair of their own. Made once here and kept in .env.local
# (never shown); making new ones later would switch off notifications on every device.
if [ -z "$(read_env VAPID_PUBLIC_KEY)" ] || [ -z "$(read_env VAPID_PRIVATE_KEY)" ]; then
  # A P-256 key pair in the form browsers expect (same as "npx web-push generate-vapid-keys"); needs only Node
  node -e 'const c=require("crypto").createECDH("prime256v1");c.generateKeys();const b=(x)=>x.toString("base64url");process.stdout.write("\n# Phone/computer notifications (made by infrastructure/aws-setup.sh; keep them, changing them turns notifications off everywhere)\nVAPID_PUBLIC_KEY="+b(c.getPublicKey())+"\nVAPID_PRIVATE_KEY="+b(c.getPrivateKey())+"\n")' >> "$ENV_FILE" \
    || fail "couldn't make the notification keys (is Node installed?)"
  echo "Made the notification keys (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY) and saved them in .env.local."
fi
MISSING=""
for k in $REQUIRED; do [ -n "$(read_env "$k")" ] || MISSING="$MISSING $k"; done
[ -z "$MISSING" ] || fail "these are empty or missing in .env.local:$MISSING"
OPTIONAL_PRESENT=""
for k in $OPTIONAL; do [ -n "$(read_env "$k")" ] && OPTIONAL_PRESENT="$OPTIONAL_PRESENT \"$k\","; done
OPTIONAL_PRESENT="${OPTIONAL_PRESENT%,}"
echo "Found the 7 required keys in .env.local; also copying:${OPTIONAL_PRESENT:- (none)}"

cd "$TF_DIR"
OIDC_EXISTS=false
aws iam list-open-id-connect-providers --query 'OpenIDConnectProviderList[].Arn' --output text \
  | grep -q "token.actions.githubusercontent.com" && OIDC_EXISTS=true
cat > terraform.tfvars <<EOF
# Written by infrastructure/aws-setup.sh (it rewrites this file each run)
region          = "$REGION"
environment     = "production"
app_domain      = "$APP_DOMAIN"
sites_domain    = "$SITES_DOMAIN"
route53_zone_id = "$ZONE_ID"
desired_count   = 1

optional_secret_keys = [${OPTIONAL_PRESENT# }]

github_repository           = "HSA-ATTOCK/agentpod-platform"
create_github_oidc_provider = $([ "$OIDC_EXISTS" = true ] && echo false || echo true)
EOF
echo "Wrote terraform.tfvars"

say "6/6 Creating everything on AWS (10-20 minutes; type yes when asked)"
terraform init -input=false -reconfigure \
  -backend-config="bucket=$BUCKET" -backend-config="key=baba/production.tfstate" -backend-config="region=$REGION"
terraform apply

ROLE_ARN="$(terraform output -raw github_deploy_role_arn)"
APP_URL="$(terraform output -raw app_url)"
SECRET_NAME="$(terraform output -raw app_secret_name)"

say "Copying your keys from .env.local into AWS Secrets Manager ($SECRET_NAME)"
SECRET_FILE="$(mktemp)"; chmod 600 "$SECRET_FILE"; trap 'rm -f "$SECRET_FILE"' EXIT
# shellcheck disable=SC2046,SC2086 # key names are single words; splitting is intended
python3 - "$SECRET_FILE" $REQUIRED $(echo "$OPTIONAL_PRESENT" | tr -d '",') <<'PY' 3<"$ENV_FILE"
import json, os, sys
out, names = sys.argv[1], sys.argv[2:]
vals = {}
for line in os.fdopen(3, encoding="utf-8"):
    line = line.strip()
    if line.startswith("export "): line = line[7:]
    if not line or line.startswith("#") or "=" not in line: continue
    k, v = line.split("=", 1); k, v = k.strip(), v.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'": v = v[1:-1]
    elif " #" in v: v = v.split(" #", 1)[0].strip()
    vals[k] = v
json.dump({n: vals[n] for n in names}, open(out, "w"))
PY
aws secretsmanager put-secret-value --secret-id "$SECRET_NAME" --secret-string "file://$SECRET_FILE" >/dev/null
rm -f "$SECRET_FILE"
echo "Saved (values not shown)."

say "GitHub settings"
GH_VARS="$(terraform output -json github_variables | python3 -c 'import json,sys;[print(k,v) for k,v in json.load(sys.stdin).items()]')"
GH_VARS="$GH_VARS
NEXT_PUBLIC_SUPABASE_URL $(read_env NEXT_PUBLIC_SUPABASE_URL)
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY $(read_env NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY)"
if command -v gh >/dev/null && gh secret set AWS_DEPLOY_ROLE_ARN --body "$ROLE_ARN" 2>/dev/null; then
  echo "$GH_VARS" | while read -r k v; do gh variable set "$k" --body "$v" >/dev/null; done
  echo "Saved the secret AWS_DEPLOY_ROLE_ARN and 6 variables to GitHub. Nothing to add by hand."
else
  echo "GitHub didn't allow saving from this terminal. Add these by hand:"
  echo "GitHub → the repository → Settings → Secrets and variables → Actions"
  echo
  echo "  'Secrets' tab → New repository secret:"
  echo "     Name:  AWS_DEPLOY_ROLE_ARN"
  echo "     Value: $ROLE_ARN"
  echo
  echo "  'Variables' tab → New repository variable (one at a time):"
  echo "$GH_VARS" | while read -r k v; do printf '     Name: %-38s Value: %s\n' "$k" "$v"; done
fi

cat <<EOF

=====================================================================
 AWS setup finished. Next: GitHub → Actions → Deploy to AWS → Run workflow
 Your app will be at: $APP_URL
=====================================================================
EOF
