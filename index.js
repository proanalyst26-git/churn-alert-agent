require('dotenv').config();
const Anthropic  = require('@anthropic-ai/sdk');
const nodemailer = require('nodemailer');
const cron       = require('node-cron');

const client = new Anthropic();

// ─── CONSTANTS ────────────────────────────────────────────────────────────────
const CHURN_THRESHOLD    = 0.55;  // risk score above this = flagged for action
const LOST_THRESHOLD     = 0.85;  // risk score above this = effectively churned
const ANNUAL_MULTIPLIER  = 12;    // monthly → annual revenue projection

// RFM weight breakdown: Recency matters most (purchase recency decays fast)
const WEIGHT_RECENCY   = 0.45;
const WEIGHT_FREQUENCY = 0.35;
const WEIGHT_MONETARY  = 0.20;

// Normalisation benchmarks (based on healthy segment = Champions)
const MAX_DAYS_RECENCY  = 90;   // 90+ days = maximum risk on recency
const MAX_FREQ          = 4.3;  // Champions' peak frequency = 1.0 score
const MAX_BASKET        = 1900; // Champions' peak basket = 1.0 score

const SEGMENTS = ['champions', 'loyal', 'atRisk', 'aboutToChurn', 'lost'];

const SEGMENT_LABELS = {
  champions:    'Champions',
  loyal:        'Loyal',
  atRisk:       'At Risk',
  aboutToChurn: 'About to Churn',
  lost:         'Lost',
};

// ─── MOCK DATA — 5 customer segments × 4 weeks ───────────────────────────────
// Replace with CRM / Google Sheets / Klaviyo API data in Phase 2

// Customer count per segment per week (last 4 weeks)
const COUNT_DATA = {
  champions:    [248, 251, 249, 245],   // slight dip — some slipping to Loyal
  loyal:        [418, 415, 413, 412],   // stable
  atRisk:       [162, 170, 180, 189],   // ⚠️  growing — customers sliding down
  aboutToChurn: [72,  80,  87,  94],    // 🔴 growing fast — urgent
  lost:         [285, 294, 303, 312],   // growing — confirms no recovery happening
};

// Average days since last purchase per segment (last 4 weeks)
const RECENCY_DATA = {
  champions:    [10, 11, 12, 12],   // recent, stable
  loyal:        [25, 26, 27, 28],   // slowly drifting
  atRisk:       [45, 48, 50, 52],   // worsening — gap since last order widening
  aboutToChurn: [65, 70, 74, 78],   // very old — losing connection fast
  lost:         [105, 110, 115, 120], // effectively gone
};

// Average monthly order frequency per segment (last 4 weeks)
const FREQUENCY_DATA = {
  champions:    [4.3, 4.2, 4.2, 4.2], // high, stable
  loyal:        [2.9, 2.8, 2.8, 2.8], // decent, stable
  atRisk:       [1.8, 1.6, 1.5, 1.4], // declining — buying less often
  aboutToChurn: [1.0, 0.9, 0.85, 0.8], // collapsing
  lost:         [0.2, 0.2, 0.2, 0.2], // minimal — accidental repurchase only
};

// Average basket value ₹ per segment (last 4 weeks)
const BASKET_DATA = {
  champions:    [1900, 1880, 1870, 1850], // slight softening
  loyal:        [1450, 1440, 1430, 1420], // stable
  atRisk:       [1100, 1050, 1010, 980],  // shrinking — trading down
  aboutToChurn: [720,  690,  660,  640],  // declining sharply
  lost:         [490,  487,  484,  480],  // floor — occasional small repurchase
};

// ─── STEP 1: PREPROCESS — RFM SCORING ────────────────────────────────────────
// Calculates risk score per segment in code — Claude never does the math
function preprocessData() {
  const summary = {};

  for (const seg of SEGMENTS) {
    const count     = COUNT_DATA[seg];
    const recency   = RECENCY_DATA[seg];
    const frequency = FREQUENCY_DATA[seg];
    const basket    = BASKET_DATA[seg];

    const currentCount    = count[3];
    const currentRecency  = recency[3];
    const currentFreq     = frequency[3];
    const currentBasket   = basket[3];

    // Trends (positive = worsening for recency/count, improving for freq/basket)
    const countTrend    = count[3] - count[0];         // +ve = more customers in segment
    const recencyTrend  = recency[3] - recency[0];     // +ve = gap widening (bad)
    const freqTrend     = +(frequency[3] - frequency[0]).toFixed(2); // -ve = buying less (bad)
    const basketTrend   = +(basket[3] - basket[0]).toFixed(0);       // -ve = spending less (bad)

    // ── RFM Risk Score (0 = no risk, 1 = maximum risk) ──────────────────────
    // Recency: days since purchase / max benchmark (more days = higher risk)
    const recencyRisk   = Math.min(currentRecency / MAX_DAYS_RECENCY, 1);
    // Frequency: inverse of normalised frequency (lower freq = higher risk)
    const frequencyRisk = Math.max(0, 1 - (currentFreq / MAX_FREQ));
    // Monetary: inverse of normalised basket (smaller basket = higher risk)
    const monetaryRisk  = Math.max(0, 1 - (currentBasket / MAX_BASKET));

    const riskScore = +(
      recencyRisk   * WEIGHT_RECENCY   +
      frequencyRisk * WEIGHT_FREQUENCY +
      monetaryRisk  * WEIGHT_MONETARY
    ).toFixed(3);

    // ── Revenue at risk (monthly → annual) ───────────────────────────────────
    const monthlyRevenue = currentCount * currentBasket * currentFreq;
    const annualRevenueAtRisk = Math.round(monthlyRevenue * ANNUAL_MULTIPLIER);

    summary[seg] = {
      label: SEGMENT_LABELS[seg],
      currentCount,
      countTrend,
      currentRecency,
      recencyTrend,
      currentFreq,
      freqTrend,
      currentBasket,
      basketTrend,
      riskScore,
      annualRevenueAtRisk,
      isAtRisk: riskScore >= CHURN_THRESHOLD && riskScore < LOST_THRESHOLD,
      isLost:   riskScore >= LOST_THRESHOLD,
    };
  }

  return summary;
}

// ─── STEP 2: IDENTIFY FLAGGED SEGMENTS ────────────────────────────────────────
function identifyFlaggedSegments(summary) {
  const atRiskSegs  = SEGMENTS.filter(s => summary[s].isAtRisk);
  const lostSegs    = SEGMENTS.filter(s => summary[s].isLost);
  const totalAtRisk = atRiskSegs.reduce((sum, s) => sum + summary[s].currentCount, 0);
  const totalRevAtRisk = atRiskSegs.reduce((sum, s) => sum + summary[s].annualRevenueAtRisk, 0);

  return { atRiskSegs, lostSegs, totalAtRisk, totalRevAtRisk };
}

// ─── STEP 3: CLAUDE ANALYSIS ──────────────────────────────────────────────────
async function analyzeWithClaude(summary, flagged) {
  console.log('🧠 Sending to Claude...');

  // Build segment table for Claude — pre-processed, structured
  const segTable = SEGMENTS.map(seg => {
    const d = summary[seg];
    const status = d.isLost ? '🔴 LOST' : d.isAtRisk ? '⚠️  AT RISK' : '✅ HEALTHY';
    return (
      `${d.label.padEnd(16)}: ` +
      `Count ${d.currentCount} (${d.countTrend >= 0 ? '+' : ''}${d.countTrend} vs 4wks)  |  ` +
      `Last purchase ${d.currentRecency}d ago (+${d.recencyTrend}d)  |  ` +
      `Freq ${d.currentFreq}/mo (${d.freqTrend >= 0 ? '+' : ''}${d.freqTrend})  |  ` +
      `Basket ₹${d.currentBasket} (${d.basketTrend >= 0 ? '+' : ''}${d.basketTrend})  |  ` +
      `Risk ${d.riskScore}  |  ${status}`
    );
  }).join('\n');

  // Rebuild the detail cleanly using segment keys
  const flaggedText = flagged.atRiskSegs.map(seg => {
    const d = summary[seg];
    return (
      `${d.label.toUpperCase()} — ${d.currentCount} customers | Risk score: ${d.riskScore}\n` +
      `  Annual revenue at stake: ₹${(d.annualRevenueAtRisk / 100000).toFixed(1)} lakh\n` +
      `  Recency: ${d.currentRecency} days since last order (was ${RECENCY_DATA[seg][0]} days 4wks ago)\n` +
      `  Frequency: ${d.currentFreq} orders/mo (was ${FREQUENCY_DATA[seg][0]} orders/mo 4wks ago)\n` +
      `  Basket: ₹${d.currentBasket} avg (was ₹${BASKET_DATA[seg][0]} 4wks ago)\n` +
      `  Segment count growing: +${d.countTrend} customers entered this segment in 4 weeks`
    );
  }).join('\n\n');

  const totalRevLakh = (flagged.totalRevAtRisk / 100000).toFixed(1);

  const prompt = `You are the customer retention intelligence engine for a D2C skincare brand.

CHURN RISK SUMMARY — THIS WEEK
Total customers flagged at risk: ${flagged.totalAtRisk}
Total annual revenue at stake: ₹${totalRevLakh} lakh
Churn risk threshold used: ${CHURN_THRESHOLD} (RFM score; max = 1.0)

FULL SEGMENT OVERVIEW:
${segTable}

FLAGGED SEGMENTS REQUIRING RETENTION ACTION:
${flaggedText}

Write the Monday morning churn alert for the CRM and retention team.
They have 5 minutes. They need one action per flagged segment.

Use EXACTLY this format:

🚨 CHURN ALERT
[One sentence: how many customers, how much revenue, why this week is different from last week.]

${flagged.atRiskSegs.map(seg => {
  const d = summary[seg];
  return `⚠️  ${d.label.toUpperCase()} — ${d.currentCount} customers | ₹${(d.annualRevenueAtRisk/100000).toFixed(1)}L annual revenue at stake
WHY THEY'RE LEAVING: [Interpret the RFM signals — what does declining recency + frequency + basket tell us about this customer's state of mind? Be specific.]
RECOMMENDED RETENTION ACTION: [One specific action. Not "send a discount." Name the mechanic, the offer, the channel, and the timing.]
DEADLINE TO ACT: [When does this window close?]`;
}).join('\n\n')}

📊 WATCH THIS WEEK
[One signal that would confirm recovery OR confirm accelerating churn — specific and measurable.]

Be direct. No hedging. Name the insight. Name the action.`;

  const response = await client.messages.create({
    model:      'claude-haiku-4-5-20251001',
    max_tokens: 800,
    messages:   [{ role: 'user', content: prompt }],
  });

  return response.content[0].text;
}

// ─── STEP 4: EMAIL ALERT ──────────────────────────────────────────────────────
async function sendAlert(analysis, summary, flagged) {
  const transporter = nodemailer.createTransport({
    host: 'sandbox.smtp.mailtrap.io',
    port: 2525,
    auth: {
      user: process.env.MAILTRAP_USER,
      pass: process.env.MAILTRAP_PASS,
    },
  });

  const date = new Date().toLocaleDateString('en-IN', {
    weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  });

  const emailBody = `
CHURN ALERT — ${date}
${'═'.repeat(58)}

${analysis}

${'─'.repeat(58)}
SEGMENT SNAPSHOT
${'─'.repeat(58)}
${SEGMENTS.map(seg => {
  const d = summary[seg];
  const flag = d.isLost ? ' 🔴' : d.isAtRisk ? ' ⚠️' : ' ✅';
  return (
    `${d.label.padEnd(16)}: ${d.currentCount} customers  |  ` +
    `Risk ${d.riskScore}  |  ` +
    `₹${(d.annualRevenueAtRisk/100000).toFixed(1)}L/yr at stake${flag}`
  );
}).join('\n')}

${'─'.repeat(58)}
Total customers at risk: ${flagged.totalAtRisk}
Total annual revenue at stake: ₹${(flagged.totalRevAtRisk/100000).toFixed(1)} lakh
${'─'.repeat(58)}
Churn Prediction Alert System — automated every Monday 7:00am
github.com/proanalyst26-git/churn-alert-agent
`.trim();

  await transporter.sendMail({
    from:    '"Churn Alert Agent" <churn@brandanalytics.ai>',
    to:      process.env.EMAIL_TO,
    subject: `🚨 Churn Alert — ${flagged.totalAtRisk} customers at risk | ${date}`,
    text:    emailBody,
  });

  console.log('📧 Alert delivered.');
}

// ─── MAIN PIPELINE ────────────────────────────────────────────────────────────
async function runChurnAlert() {
  console.log('\n🚨 Churn Prediction Alert System starting...\n');

  console.log('📊 Step 1: Ingesting segment data + calculating RFM risk scores...');
  const summary = preprocessData();
  SEGMENTS.forEach(seg => {
    const d = summary[seg];
    console.log(`   ${d.label.padEnd(16)}: Risk score ${d.riskScore}  |  ${d.isLost ? '🔴 Lost' : d.isAtRisk ? '⚠️  At risk' : '✅ Healthy'}`);
  });

  console.log('\n🔍 Step 2: Identifying segments requiring retention action...');
  const flagged = identifyFlaggedSegments(summary);
  if (flagged.atRiskSegs.length > 0) {
    console.log(`   ⚠️  ${flagged.totalAtRisk} customers flagged across ${flagged.atRiskSegs.length} segment(s): ${flagged.atRiskSegs.map(s => SEGMENT_LABELS[s]).join(', ')}`);
    console.log(`   Annual revenue at stake: ₹${(flagged.totalRevAtRisk/100000).toFixed(1)} lakh`);
  } else {
    console.log('   ✅ No segments above churn threshold this week.');
  }

  console.log('\n🧠 Step 3: Claude interpreting churn signals + drafting retention brief...');
  const analysis = await analyzeWithClaude(summary, flagged);
  console.log('\n─── Claude Output ───────────────────────────────────────────');
  console.log(analysis);
  console.log('─────────────────────────────────────────────────────────────\n');

  console.log('📧 Step 4: Sending churn alert to retention team...');
  await sendAlert(analysis, summary, flagged);

  console.log('\n✅ Churn Alert complete.\n');
}

// ─── RUN ──────────────────────────────────────────────────────────────────────
if (process.argv[2] === 'now') {
  runChurnAlert().catch(console.error);
} else {
  console.log('⏰ Churn Alert Agent scheduled — fires every Monday at 7:00am');
  cron.schedule('0 7 * * 1', () => {
    runChurnAlert().catch(console.error);
  });
}
