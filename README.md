# Churn Prediction Alert System 🚨

> An AI agent that scores every customer segment by churn risk every Monday at 7am, identifies segments in freefall, quantifies the annual revenue at stake, and delivers one specific retention action per flagged segment to the CRM team — before the morning stand-up.

---

## The Problem It Solves

D2C brands lose customers silently. By the time someone stops buying, the window to win them back has already closed. The CRM team needs to act on early signals — not on customers who have already churned.

**Churn Prediction Alert System catches the slide before it becomes a fall.** It uses RFM scoring (Recency, Frequency, Monetary) to rank every customer segment by churn risk, flags the ones that need retention action this week, and tells the team exactly what to do — with a deadline.

---

## How It Works

```
5 customer segments × 4-week data → RFM scoring in code → Threshold check → Claude (Haiku) → Email alert
          ↑                                ↑                      ↑                  ↑
  Count, recency,              Weighted risk score        CHURN_THRESHOLD       Retention brief
  frequency, basket            (0 = safe, 1 = lost)          = 0.55            per flagged segment
```

**Key design decision:** RFM scoring, revenue-at-risk calculation, and segment flagging all happen in JavaScript before Claude sees anything. Claude receives a clean brief and returns retention recommendations — it never does the math.

---

## RFM Scoring Model

Each segment gets a risk score from 0 (no risk) to 1 (churned) using three signals:

| Signal | Weight | Logic |
|---|---|---|
| **Recency** | 45% | Days since last purchase ÷ 90-day max. More days = higher risk. |
| **Frequency** | 35% | Inverse of normalised order frequency. Buying less often = higher risk. |
| **Monetary** | 20% | Inverse of normalised basket value. Spending less = higher risk. |

**Why Recency gets the highest weight:** In D2C skincare, repurchase cycles are predictable (typically 30–45 days). A customer breaking their purchase cycle is a stronger signal than a small basket drop.

**Thresholds:**

| Score | Status |
|---|---|
| 0.00 – 0.54 | ✅ Healthy — no action required |
| 0.55 – 0.84 | ⚠️ At Risk — retention action required this week |
| 0.85 – 1.00 | 🔴 Lost — reported for awareness, not actioned |

---

## Architecture

```
index.js
├── MOCK DATA           — 5 segments × 4 weeks (Count, Recency, Frequency, Basket)
├── preprocessData()    — calculates RFM risk score, revenue at risk per segment,
│                         count trend (how fast segments are growing)
├── identifyFlaggedSegments() — filters segments above CHURN_THRESHOLD
├── analyzeWithClaude() — sends structured brief, gets retention action per flagged segment
├── sendAlert()         — delivers via Nodemailer (Mailtrap SMTP)
└── node-cron           — fires every Monday at 7:00am (before stand-up)
```

---

## Customer Segments

| Segment | Typical Profile | Risk Range |
|---|---|---|
| Champions | Last order <15 days ago, 4+ orders/month, high basket | 0.05 – 0.15 |
| Loyal | Regular buyers, stable frequency and basket | 0.25 – 0.40 |
| At Risk | Last order 45–60 days ago, frequency declining, basket shrinking | 0.55 – 0.70 |
| About to Churn | Last order 60–90 days ago, frequency collapsing | 0.75 – 0.85 |
| Lost | 90+ days, minimal activity | 0.85 – 1.00 |

---

## Sample Output (Claude's analysis)

```
🚨 CHURN ALERT
283 customers representing ₹36.9L in annual revenue are at risk of churning —
49 new entries to at-risk segments in 4 weeks, signalling accelerating disengagement.

⚠️  AT RISK — 189 customers | ₹31.1L annual revenue at stake
WHY THEY'RE LEAVING: These customers have gone silent. Last purchase was 52 days ago,
frequency has dropped 22%, basket fell ₹120. They're stretching purchase intervals —
suggesting product dissatisfaction, competing alternatives, or simply forgetting you exist.
This is the last engagement window before they slip to "About to Churn."

RECOMMENDED RETENTION ACTION: Send a personalised SMS + email today with a "We miss you"
win-back offer: 20% off + free shipping, valid 7 days only. Segment by top 3 purchased
categories and link directly to their most-bought product line.

DEADLINE TO ACT: 48 hours. Conversion probability drops 35% after Wednesday.

⚠️  ABOUT TO CHURN — 94 customers | ₹5.8L annual revenue at stake
WHY THEY'RE LEAVING: 78 days without a purchase, frequency halved, basket down 11%.
They've mentally exited. Generic campaigns won't work.

RECOMMENDED RETENTION ACTION: Phone top 30 by LTV with a scripted apology + ₹500
account credit. For remaining 64: handwritten postcard with QR code linking to a
₹750 gift card (no expiry, no minimum purchase). This segment responds to personal
touch, not algorithms.

DEADLINE TO ACT: 72 hours. Recovery probability drops below 15% at 90 days inactive.

📊 WATCH THIS WEEK
If email open rate <22% or conversion <3.8% → escalate to product team (product issue,
not engagement issue). If conversion >5.2% → scale creative to Champions + Loyal as
preventative. Monitor: net segment movement downward by Friday EOD. Target: zero.
```

---

## Stack

| Layer | Tool |
|---|---|
| LLM | Claude Haiku (`claude-haiku-4-5-20251001`) via Anthropic SDK |
| Email | Nodemailer + Mailtrap SMTP |
| Scheduling | node-cron (`0 7 * * 1` — Monday 7am) |
| Runtime | Node.js |

---

## Run It

```bash
# Install
npm install

# Copy env template
cp .env.example .env
# Fill in: ANTHROPIC_API_KEY, MAILTRAP_USER, MAILTRAP_PASS, EMAIL_TO

# Run immediately (test mode)
node index.js now

# Run on schedule (Monday 7am)
node index.js
```

---

## Data Sources (Phase 1: Mock → Phase 2: Live)

| Metric | Phase 1 | Phase 2 |
|---|---|---|
| Customer count per segment | Hardcoded mock arrays | Klaviyo / CRM API |
| Days since last purchase | Hardcoded mock arrays | Klaviyo / CRM API |
| Order frequency | Hardcoded mock arrays | Shopify / WooCommerce API |
| Average basket value | Hardcoded mock arrays | Shopify / WooCommerce API |

The `preprocessData()` and RFM scoring functions are source-agnostic — swapping mock data for live API calls requires no changes to the Claude prompt or email layer.

---

## AI Design Decisions

**Why Haiku, not Sonnet?**
Claude receives ~500 tokens of structured segment data and returns ~800 tokens of two retention briefs. The task is pattern interpretation over a clean input — not reasoning across ambiguous signals. Haiku handles this well at ~₹200/month.

**Why one action per segment, not a campaign calendar?**
A campaign calendar for 5 segments across 4 channels produces 20 ideas and zero prioritisation. One action per flagged segment, with a deadline, produces two decisions that can be executed before Wednesday.

**Why is "Lost" reported but not actioned?**
Recovery probability below 15% means retention spend on lost customers has negative ROI in most D2C categories. The agent surfaces the lost segment count for product/brand awareness — if it's growing fast, that's a product problem, not a CRM problem.

**Why revenue at risk is annualised:**
`count × avg basket × monthly frequency × 12`. A ₹31L annual figure hits differently than "189 customers are inactive." Urgency drives action.

---

## What's Next (Roadmap)

- [ ] Phase 2: Connect to Klaviyo + Shopify APIs for live segment data
- [ ] Add individual customer-level flagging for top 50 by LTV
- [ ] WhatsApp alert delivery option (Twilio)
- [ ] Retention action tracking — did the team execute? Did it work?
- [ ] Eval harness: test Claude output against golden retention briefs

---

## Author

**Kushal Mehta** — AI Automation Builder | FMCG & Consumer Domain Expert

[LinkedIn](https://www.linkedin.com/in/kushal-mehta-0724j-1124n) · [GitHub](https://github.com/proanalyst26-git)

> Built as part of a 3-month AI developer learning journey targeting AI PM roles in FMCG/D2C.