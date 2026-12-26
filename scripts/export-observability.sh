#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"
STACK_NAME="${STACK_NAME:-rate-limited-api-gateway-stack}"
ENV_PREFIX="${ENV_PREFIX:-rlg}"
DASHBOARD_NAME="${DASHBOARD_NAME:-RateLimitedApiGateway-Dashboard}"
PROJECT_TAG="${PROJECT_TAG:-rate-limited-api-gateway}"
OWNER_TAG="${OWNER_TAG:-24110239-DinhDucKhang}"

mkdir -p observability

echo "=== 0. Xac minh danh tinh phien AWS Learner Lab ==="
ACCOUNT_ID="$(aws sts get-caller-identity \
  --region "$REGION" \
  --query "Account" \
  --output text \
  --no-cli-pager)"

if [ -z "$ACCOUNT_ID" ] || [ "$ACCOUNT_ID" = "None" ]; then
  echo "LOI: Khong lay duoc AWS Account ID (kiem tra lai phien AWS Learner Lab)." >&2
  exit 1
fi
echo "-> Account: ${ACCOUNT_ID} | Region: ${REGION} | Stack: ${STACK_NAME}"

DASH_TMP="observability/.dashboard.json.tmp"
ALARMS_TMP="observability/.alarms.json.tmp"
cleanup_tmp() {
  rm -f "$DASH_TMP" "$ALARMS_TMP"
}
trap cleanup_tmp EXIT

echo "=== 1. Xuat live CloudWatch Dashboard (${DASHBOARD_NAME}) -> observability/dashboard.json ==="
RAW_BODY="$(aws cloudwatch get-dashboard \
  --dashboard-name "$DASHBOARD_NAME" \
  --region "$REGION" \
  --query "DashboardBody" \
  --output text \
  --no-cli-pager)"

if [ -z "$RAW_BODY" ] || [ "$RAW_BODY" = "None" ]; then
  echo "LOI: CloudWatch Dashboard '${DASHBOARD_NAME}' rong hoac khong ton tai tai ${REGION}." >&2
  exit 1
fi

printf '%s' "$RAW_BODY" | node -e '
  const fs = require("node:fs");
  const raw = fs.readFileSync(0, "utf8").trim();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    console.error("LOI: DashboardBody khong phai JSON hop le:", err.message);
    process.exit(1);
  }
  if (!Array.isArray(parsed?.widgets) || parsed.widgets.length === 0) {
    console.error("LOI: Dashboard khong co widget nao.");
    process.exit(1);
  }
  fs.writeFileSync(process.argv[1], JSON.stringify(parsed, null, 2) + "\n", "utf8");
  console.log(`-> Da xac minh Dashboard: ${parsed.widgets.length} widgets.`);
' "$DASH_TMP"

echo "=== 2. Xuat live 3 CloudWatch Alarms (${ENV_PREFIX}-*) -> observability/alarms.json ==="
ALARM_1="${ENV_PREFIX}-high-dlq-messages-detected"
ALARM_2="${ENV_PREFIX}-low-dlq-messages-detected"
ALARM_3="${ENV_PREFIX}-mock-429-detected"

RAW_ALARMS="$(aws cloudwatch describe-alarms \
  --alarm-names "$ALARM_1" "$ALARM_2" "$ALARM_3" \
  --region "$REGION" \
  --output json \
  --no-cli-pager)"

if [ -z "$RAW_ALARMS" ] || [ "$RAW_ALARMS" = "None" ]; then
  echo "LOI: describe-alarms tra ve rong tai ${REGION}." >&2
  exit 1
fi

printf '%s' "$RAW_ALARMS" | node -e '
  const fs = require("node:fs");
  const [
    outPath, stackName, region, accountId, envPrefix, projectTag, ownerTag, a1, a2, a3,
  ] = process.argv.slice(1);

  const expectedNames = [a1, a2, a3].sort();
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch (err) {
    console.error("LOI: describe-alarms khong phai JSON hop le:", err.message);
    process.exit(1);
  }

  const liveAlarms = Array.isArray(parsed?.MetricAlarms) ? parsed.MetricAlarms : [];
  if (liveAlarms.length !== 3) {
    console.error(
      `LOI: Ky vong dung 3 CloudWatch Alarms (${expectedNames.join(", ")}), thuc te tim thay ${liveAlarms.length}.`
    );
    process.exit(1);
  }

  const sorted = [...liveAlarms].sort((x, y) =>
    String(x.AlarmName || "").localeCompare(String(y.AlarmName || ""))
  );
  for (const name of expectedNames) {
    if (!sorted.some((a) => a.AlarmName === name)) {
      console.error(`LOI: Thieu CloudWatch Alarm bat buoc: ${name}`);
      process.exit(1);
    }
  }

  for (const a of sorted) {
    console.log(`  -> Live Alarm: ${a.AlarmName} | State=${a.StateValue} | Stat=${a.Statistic}`);
  }

  const snsTopicName = `${envPrefix}-gateway-alerts`;
  const output = {
    Metadata: {
      StackName: stackName,
      Region: region,
      AccountId: accountId,
      SnsTopicName: snsTopicName,
      SnsTopicArn: `arn:aws:sns:${region}:${accountId}:${snsTopicName}`,
      Tags: [
        { Key: "Project", Value: projectTag },
        { Key: "Owner", Value: ownerTag },
      ],
    },
    MetricAlarms: sorted.map((a) => ({
      AlarmName: a.AlarmName,
      AlarmDescription: a.AlarmDescription || "",
      Namespace: a.Namespace,
      MetricName: a.MetricName,
      Dimensions: Array.isArray(a.Dimensions) ? a.Dimensions : [],
      Statistic: a.Statistic,
      Period: a.Period,
      EvaluationPeriods: a.EvaluationPeriods,
      Threshold: a.Threshold,
      ComparisonOperator: a.ComparisonOperator,
      TreatMissingData: a.TreatMissingData,
      AlarmActions: Array.isArray(a.AlarmActions) ? a.AlarmActions : [],
    })),
  };

  fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + "\n", "utf8");
  console.log(`-> Da xac minh Alarms: ${output.MetricAlarms.length}/3 (giu nguyen Metadata & sort theo AlarmName).`);
' "$ALARMS_TMP" "$STACK_NAME" "$REGION" "$ACCOUNT_ID" "$ENV_PREFIX" "$PROJECT_TAG" "$OWNER_TAG" "$ALARM_1" "$ALARM_2" "$ALARM_3"

mv "$DASH_TMP" observability/dashboard.json
mv "$ALARMS_TMP" observability/alarms.json
echo "=== Hoan tat xuat observability/dashboard.json & observability/alarms.json ==="
