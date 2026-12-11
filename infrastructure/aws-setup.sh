#!/usr/bin/env bash
# One-command AWS setup for Baba (docs/DEPLOYMENT_GUIDE.md, part C).
#   bash infrastructure/aws-setup.sh                 (no domain yet: Baba gets a https://<id>.cloudfront.net address)
#   bash infrastructure/aws-setup.sh yourdomain.com  (with a domain bought in Route 53; run again to add one later)
#   bash infrastructure/aws-setup.sh yourdomain.com --dns-elsewhere
#                                                    (the domain's DNS stays where it is, e.g. Cloudflare: it
#                                                     shows the records to add there and waits for them)
#   Add --app-name baba to put Baba at baba.yourdomain.com instead of app.yourdomain.com, and
#   --sites-name web for customer websites at <name>.web.yourdomain.com instead of <name>.sites.…
#   AWS bill alert: an email when the month's AWS bill passes 80% or 100% of an amount, or is forecast
#   to go over. On at $100 a month, to ERROR_ALERT_EMAIL (or the Gmail Baba sends from); change it with
#   --budget 150 and --budget-email you@example.com, or turn it off with --budget 0. Later runs keep it.
# Needs: an AWS login in this terminal (`aws configure`).
# Safe to run again: it reuses what already exists. Run it again the same way as the first time: once there's
# a domain, a run without it (or with another one) stops before changing anything, unless you add --change-domain.
set -euo pipefail

DOMAIN=""; DNS_ELSEWHERE=false; APP_NAME="app"; SITES_NAME="sites"; CHANGE_DOMAIN=false; BUDGET=""; BUDGET_EMAIL=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dns-elsewhere|--cloudflare) DNS_ELSEWHERE=true ;;
    --change-domain) CHANGE_DOMAIN=true ;;
    --app-name=*) APP_NAME="${1#*=}" ;;
    --app-name) APP_NAME="${2:-}"; shift ;;
    --sites-name=*) SITES_NAME="${1#*=}" ;;
    --sites-name) SITES_NAME="${2:-}"; shift ;;
    --budget=*) BUDGET="${1#*=}" ;;
    --budget) BUDGET="${2:-}"; shift ;;
    --budget-email=*) BUDGET_EMAIL="${1#*=}" ;;
    --budget-email) BUDGET_EMAIL="${2:-}"; shift ;;
    -*) printf 'Unknown option %s\n' "$1" >&2; exit 1 ;;
    *) DOMAIN="$1" ;;
  esac
  shift
done
for n in "$APP_NAME" "$SITES_NAME"; do
  [[ "$n" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?$ ]] \
    || { printf 'The app/sites name must be one word of letters, numbers or dashes (like baba), not "%s"\n' "$n" >&2; exit 1; }
done
[ "$APP_NAME" != "$SITES_NAME" ] || { echo "The app and sites names must differ" >&2; exit 1; }
# One plain email address (no spaces, quotes or backslashes: it goes into the settings file)
EMAIL_RE='^[^@[:space:]"\\]+@[^@[:space:]"\\]+\.[^@[:space:]"\\]+$'
[ -z "$BUDGET" ] || [[ "$BUDGET" =~ ^[0-9]+(\.[0-9]{1,2})?$ ]] \
  || { printf 'The --budget amount must be a number of US dollars a month, like 150 (0 turns the bill alert off), not "%s"\n' "$BUDGET" >&2; exit 1; }
[ -z "$BUDGET_EMAIL" ] || [[ "$BUDGET_EMAIL" =~ $EMAIL_RE ]] \
  || { printf 'The --budget-email must be one email address, not "%s"\n' "$BUDGET_EMAIL" >&2; exit 1; }
REGION="us-east-1"
TF_VERSION="1.9.8"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TF_DIR="$ROOT/infrastructure/terraform"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }

DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN#http://}"; DOMAIN="${DOMAIN%/}"; DOMAIN="${DOMAIN#"$APP_NAME".}"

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
if [ -z "$DOMAIN" ] && [ "$DNS_ELSEWHERE" = true ]; then
  fail "--dns-elsewhere needs the domain too, e.g. bash infrastructure/aws-setup.sh yourdomain.com --dns-elsewhere"
elif [ -z "$DOMAIN" ]; then
  ZONE_ID=""; APP_DOMAIN=""; SITES_DOMAIN=""
  echo "No domain: Baba gets a free https://<id>.cloudfront.net address. Live customer websites stay off"
  echo "until you add a domain (run this again with it). Website previews still work."
elif [ "$DNS_ELSEWHERE" = true ]; then
  ZONE_ID=""; APP_DOMAIN="$APP_NAME.$DOMAIN"; SITES_DOMAIN="$SITES_NAME.$DOMAIN"
  echo "DNS stays with your current provider (e.g. Cloudflare) → Baba at $APP_DOMAIN, websites at <name>.$SITES_DOMAIN"
  echo "You'll add a few records there; this script shows them and waits."
else
  ZONE_ID="$(aws route53 list-hosted-zones-by-name --dns-name "$DOMAIN." --max-items 1 \
    --query "HostedZones[?Name=='$DOMAIN.'] | [0].Id" --output text | sed 's#/hostedzone/##')"
  [ -n "$ZONE_ID" ] && [ "$ZONE_ID" != "None" ] \
    || fail "no Route 53 hosted zone for $DOMAIN. If you just bought it, wait until registration finishes (Route 53 → Registered domains) and try again."
  APP_DOMAIN="$APP_NAME.$DOMAIN"; SITES_DOMAIN="$SITES_NAME.$DOMAIN"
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
terraform init -input=false -reconfigure \
  -backend-config="bucket=$BUCKET" -backend-config="key=baba/production.tfstate" -backend-config="region=$REGION"

# The domain the setup on AWS uses now, from Terraform's records. A run without it (or with another one)
# would take Baba's address and the live websites off it, so that needs --change-domain.
read -r OLD_APP OLD_SITES OLD_ROUTE53 OLD_BUDGET OLD_BUDGET_EMAIL < <(terraform show -json | python3 -c '
import json, sys
try:
    resources = json.load(sys.stdin).get("values", {}).get("root_module", {}).get("resources", [])
except ValueError:
    resources = []
app, sites, route53, budget, email = "-", "-", "no", "-", "-"
for r in resources:
    v = r.get("values") or {}
    if r.get("type") == "aws_acm_certificate" and r.get("name") == "app":
        app = v.get("domain_name") or "-"
    elif r.get("type") == "aws_acm_certificate" and r.get("name") == "sites":
        d = v.get("domain_name") or "-"
        sites = d[2:] if d.startswith("*.") else d
    elif r.get("type") == "aws_route53_record":
        route53 = "yes"
    elif r.get("type") == "aws_budgets_budget" and r.get("name") == "monthly":
        try:
            budget = "%g" % float(v.get("limit_amount"))
        except (TypeError, ValueError):
            pass
        for n in v.get("notification") or []:
            for e in n.get("subscriber_email_addresses") or []:
                if email == "-" and e and " " not in e:
                    email = e
print(app, sites, route53, budget, email)
')
[ "$OLD_APP" = - ] && OLD_APP=""
[ "$OLD_SITES" = - ] && OLD_SITES=""
[ "$OLD_BUDGET" = - ] && OLD_BUDGET=""
[ "$OLD_BUDGET_EMAIL" = - ] && OLD_BUDGET_EMAIL=""
CHANGES=""
if [ -n "$OLD_APP" ] && [ "$OLD_APP" != "$APP_DOMAIN" ]; then
  CHANGES="$CHANGES
  - Baba's address: https://$OLD_APP → ${APP_DOMAIN:+https://$APP_DOMAIN}${APP_DOMAIN:-a new https://<id>.cloudfront.net address}"
fi
if [ -n "$OLD_SITES" ] && [ "$OLD_SITES" != "$SITES_DOMAIN" ]; then
  CHANGES="$CHANGES
  - Live customer websites: <name>.$OLD_SITES → ${SITES_DOMAIN:+<name>.$SITES_DOMAIN}${SITES_DOMAIN:-switched off}"
fi
if [ -n "$CHANGES" ] && [ "$CHANGE_DOMAIN" != true ]; then
  BASE="${OLD_APP:-$OLD_SITES}"; BASE="${BASE#*.}"
  KEEP="bash infrastructure/aws-setup.sh $BASE"
  [ "$OLD_ROUTE53" = yes ] || KEEP="$KEEP --dns-elsewhere"
  if [ -n "$OLD_APP" ] && [ "${OLD_APP%%.*}" != app ]; then KEEP="$KEEP --app-name ${OLD_APP%%.*}"; fi
  if [ -n "$OLD_SITES" ] && [ "${OLD_SITES%%.*}" != sites ]; then KEEP="$KEEP --sites-name ${OLD_SITES%%.*}"; fi
  {
    echo
    echo "Your setup on AWS uses a domain, and this run would change it:$CHANGES"
    echo
    echo "To keep it, run the setup with your domain, the same way as the first time:"
    echo "  $KEEP"
    [ -n "$OLD_APP" ] || echo "  (If Baba's address isn't app.$BASE, add --app-name with its first part: for baba.$BASE, --app-name baba.)"
    echo "To change or remove the domain on purpose, add --change-domain."
  } >&2
  fail "nothing was changed."
fi

OIDC_EXISTS=false
aws iam list-open-id-connect-providers --query 'OpenIDConnectProviderList[].Arn' --output text \
  | grep -q "token.actions.githubusercontent.com" && OIDC_EXISTS=true
# AWS bill alert: what this run asks for, else what's set up already, else $100 to the first email found
BUDGET="${BUDGET:-${OLD_BUDGET:-100}}"
if [ -z "$BUDGET_EMAIL" ] && [[ "$OLD_BUDGET_EMAIL" =~ $EMAIL_RE ]]; then BUDGET_EMAIL="$OLD_BUDGET_EMAIL"; fi
for k in ERROR_ALERT_EMAIL CONTACT_EMAIL GMAIL_USER; do
  [ -z "$BUDGET_EMAIL" ] || break
  v="$(read_env "$k")"
  if [[ "$v" =~ $EMAIL_RE ]]; then BUDGET_EMAIL="$v"; fi
done
if [[ "$BUDGET" =~ ^0+(\.0+)?$ ]]; then
  BUDGET=0
  echo "AWS bill alert: off (turn it on with --budget 150 --budget-email you@example.com)."
elif [ -z "$BUDGET_EMAIL" ]; then
  BUDGET=0
  echo "AWS bill alert: off, because there's no email address to send it to. Add --budget-email you@example.com to turn it on."
else
  echo "AWS bill alert: emails $BUDGET_EMAIL when the AWS bill passes 80% or 100% of \$$BUDGET a month, or is forecast to go over (change it with --budget and --budget-email; --budget 0 turns it off)."
fi
if [ "$BUDGET" = 0 ]; then BUDGET_EMAILS="[]"; else BUDGET_EMAILS="[\"$BUDGET_EMAIL\"]"; fi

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

budget_monthly_usd  = $BUDGET
budget_alert_emails = $BUDGET_EMAILS
EOF
echo "Wrote terraform.tfvars"

say "6/6 Creating everything on AWS (10-20 minutes; type yes when asked)"
# Shows a record as it's typed into Cloudflare (or any DNS provider): the name without the domain
record_line() { # type name value
  local name="${2%.}" value="${3%.}"
  name="${name%".$DOMAIN"}"; [ "$name" = "$DOMAIN" ] && name="@"
  printf '     Type: %-6s Name: %-45s Target: %s\n' "$1" "$name" "$value"
}

if [ "$DNS_ELSEWHERE" = true ]; then
  # AWS only attaches a certificate once it's issued, and it's issued once these records exist
  say "6a Making the HTTPS certificates first (type yes when asked)"
  terraform apply -target=aws_acm_certificate.app -target=aws_acm_certificate.sites
  CERTS="$(terraform show -json | python3 -c '
import json, sys
state = json.load(sys.stdin).get("values", {}).get("root_module", {})
for r in state.get("resources", []):
    if r["type"] != "aws_acm_certificate":
        continue
    v = r["values"]
    for o in v.get("domain_validation_options") or []:
        print(v["arn"], o["resource_record_type"], o["resource_record_name"], o["resource_record_value"])
')"
  [ -n "$CERTS" ] || fail "couldn't read the certificates' records. Run this again in a minute."
  echo
  echo "====================================================================="
  echo " Add these records in Cloudflare: your domain → DNS → Records → Add record."
  echo " For each one, set Proxy status to \"DNS only\" (grey cloud) and TTL to Auto."
  echo "$CERTS" | while read -r _ type name value; do record_line "$type" "$name" "$value"; done | sort -u
  echo " (They only prove to AWS that you own the domain; they don't change your website or email.)"
  echo "====================================================================="
  say "Waiting for AWS to see them and issue the certificates (usually 5-30 minutes; leave this running)"
  for arn in $(echo "$CERTS" | awk '{print $1}' | sort -u); do
    for i in $(seq 1 240); do
      status="$(aws acm describe-certificate --certificate-arn "$arn" --region "$REGION" --query Certificate.Status --output text)"
      if [ "$status" = "ISSUED" ]; then echo "Issued: $arn"; break; fi
      [ "$status" = "PENDING_VALIDATION" ] || fail "certificate $arn is $status. Check the records above, then run this again."
      [ "$i" = 240 ] && fail "still waiting after 2 hours. Check the records above (DNS only, no typos), then run this again."
      [ $((i % 5)) = 1 ] && echo "  still waiting… ($(date +%H:%M))"
      sleep 30
    done
  done
  say "6b Creating the rest on AWS (type yes when asked)"
fi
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

if [ "$DNS_ELSEWHERE" = true ]; then
  echo
  echo "====================================================================="
  echo " Last DNS step: add these two records in Cloudflare too (Proxy status: DNS only, grey cloud):"
  echo " (If a record with the same Name is already there, edit it instead of adding a second one.)"
  record_line CNAME "$APP_DOMAIN" "$(terraform output -raw load_balancer_dns)"
  record_line CNAME "*.$SITES_DOMAIN" "$(terraform output -raw sites_cloudfront_domain)"
  echo " Keep the certificate records from before: AWS uses them to renew the certificates every year."
  echo "====================================================================="
fi

cat <<EOF

=====================================================================
 AWS setup finished. Next: GitHub → Actions → Deploy to AWS → Run workflow
 Your app will be at: $APP_URL
=====================================================================
EOF
