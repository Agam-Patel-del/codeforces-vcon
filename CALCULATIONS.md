# Rating & Performance Calculation Engine

This document provides a clear, step-by-step breakdown of the formulas, algorithms, and models used by **Codeforces-Vcon** to calculate simulated ranks, projected rating changes ($\Delta$), and pure performance ratings.

---

## 1. Simulated Live Rank Determination

When you complete a virtual contest, your total points and penalties are calculated from your submission timestamps:

### A. Codeforces Scoring (CF Rules)
For problems with initial point value $M$ in a contest of duration $D_{\text{minutes}}$ (default 120 min for 2h, 150 min for 2.5h):

$$\text{Problem Points} = \max\left(\text{round}(0.3 \times M),\; M - \left\lfloor \frac{M \times T_{\text{minutes}}}{C_{\text{time}}} \right\rfloor - 50 \times W\right)$$

Where the time coefficient $C_{\text{time}}$ scales with contest duration:
$$C_{\text{time}} = D_{\text{minutes}} \times \frac{25}{12} = \frac{D_{\text{minutes}}}{0.48}$$

* For a **2-hour contest** ($D = 120\text{ min}$): $C_{\text{time}} = 250$
* For a **2.5-hour contest** ($D = 150\text{ min}$): $C_{\text{time}} = 312.5$
* For a **2h 15m contest** ($D = 135\text{ min}$): $C_{\text{time}} = 281.25$
* $T_{\text{minutes}}$: Minutes elapsed from contest start to your Accepted (`OK`) submission ($\lfloor \text{seconds} / 60 \rfloor$).
* $W$: Number of incorrect attempts prior to Accepted (excluding compilation errors and pretest 1 failures).

### B. ICPC Scoring

$$\text{Total Penalty} = \sum_{\text{solved problems}} \left(T_{\text{minutes}} + 10 \times W\right)$$

### C. Live Standings Placement
Your final rank is determined by comparing your total points and penalty against every official live contestant:
* A contestant ranks **ahead of you** if:
  1. They have **more points** than you, **OR**
  2. They have the **same points**, but with a **lower penalty** than you.

$$\text{Simulated Rank} = 1 + \text{Count of official contestants who beat your score}$$

Notes:
* Only **official** rows (`participantType = CONTESTANT`) are compared; other virtual participants are ignored.
* For each problem, the **first** accepted submission counts; later re-submissions are ignored.
* Wrong attempts count only if they passed at least one test (`passedTestCount > 0`) and were not compilation errors.
* Under CF rules ties in points share the rank (penalty is not used); under ICPC rules a lower penalty ranks ahead.

---

## 2. Expected Rank Model ($\text{Seed}$)

The expected performance of any rating is based on the **Elo / Bradley-Terry win-probability model**.

### A. Win Probability
The probability that contestant $A$ (rating $R_A$) beats contestant $B$ (rating $R_B$) is:

$$P(A > B) = \frac{1}{1 + 10^{(R_B - R_A) / 400}}$$

* If both contestants have equal ratings ($R_A = R_B$), $P = 0.50$ (50% chance).
* If $R_A$ is 400 points higher than $R_B$, $P \approx 0.91$ (91% chance to win).

### B. Expected Rank ($\text{Seed}$)
The **$\text{Seed}$** of rating $R$ is the expected rank a contestant with that rating would achieve against the entire field of $N$ participants:

$$\text{Seed}(R) = 1 + \sum_{i=1}^{N} P(\text{Contestant}_i > R) = 1 + \sum_{i=1}^{N} \frac{1}{1 + 10^{(R - R_i) / 400}}$$

* Higher hypothetical rating $R \implies$ lower expected rank number (closer to 1st place).

---

## 3. Projected Rating Delta ($\Delta$)

The projected rating change simulates the official Codeforces rating update procedure in 4 steps:

### Step 1: Geometric Mean Target Rank
Using the user's initial rating $R_{\text{init}}$ before the contest, compute their expected rank $S_{\text{init}} = \text{Seed}(R_{\text{init}})$. The target geometric midpoint rank $m$ is:

$$m = \sqrt{\text{Actual Rank} \times S_{\text{init}}}$$

### Step 2: Target Rating
Find the target rating $R_{\text{target}}$ corresponding to rank $m$:

$$\text{Seed}(R_{\text{target}}) = m$$

### Step 3: Raw Delta

$$\Delta_{\text{raw}}(R) = \left\lfloor \frac{R_{\text{target}} - R}{2} \right\rfloor$$

### Step 4: Multi-Tier Contest Adjustments
To ensure rating conservation across the entire contest:

1. **Global Contest Deflation Adjustment ($adj_1$):**

   $$adj_1 = \left\lfloor -\frac{\sum \Delta_{\text{raw}}}{N} \right\rfloor - 1$$

2. **Top-Tier Zero-Sum Balance ($adj_2$):**
   Balances the rating shift for the top $k$ performers:

   $$k = \min\left(4 \times \mathrm{round}(\sqrt{N}),\ N\right)$$

   $$adj_2 = \min\left(0, \max\left(-10, \left\lfloor -\frac{\sum_{i=1}^{k} (\Delta_{\text{raw}, i} + adj_1)}{k} \right\rfloor\right)\right)$$

3. **Final Projected Delta:**

   $$\Delta(R) = \Delta_{\text{raw}}(R) + \text{adjustment}, \quad \text{where } \text{adjustment} = adj_1 + adj_2$$

---

## 4. Performance Rating ($R_{\text{perf}}$)

### What is Performance Rating?
While your official rating changes gradually over time, your **Performance Rating** measures your **pure skill output in a single contest**. It is defined as the rating at which your projected rating change ($\Delta$) in that contest would be exactly zero:

$$\Delta(R_{\text{perf}}) = \Delta_{\text{raw}}(R_{\text{perf}}) + \text{adjustment} = 0$$

> *"What rating should you have such that competing in this round leaves your rating completely unchanged ($\Delta = 0$) after all contest deflation adjustments?"*

### How It Is Calculated (Binary Search)
Since projected delta $\Delta(R)$ strictly decreases as rating $R$ increases, the engine finds $R_{\text{perf}}$ rapidly using binary search over the rating range $[-500, 6000]$:

```text
Low = -500, High = 6000
While (Low < High):
    Mid = (Low + High) / 2
    If (RawDelta(Mid, Actual_Rank) + Adjustment <= 0):
        High = Mid  // Rating is high enough (delta <= 0)
    Else:
        Low = Mid + 1 // Rating is too low (delta > 0)
Return Low
```

There is no special case for rank 1: its performance is found by the same search (bounded by the 6000 upper limit), so a first place in a stronger field gives a higher number than a first place in a weaker one.

---

## 5. Recent Form vs. Historical Baseline

To provide immediate visibility into recent momentum:

### A. Historical Baseline (All-Time Average)
The mean performance rating across all your recorded virtual and unrated contests:

$$\overline{R}_{\text{all-time}} = \frac{1}{N} \sum_{i=1}^{N} R_{\text{perf}, i}$$

### B. Recent Form (Last 5 Contests Average)
The mean performance rating across your 5 most recent contests:

$$\overline{R}_{\text{last 5}} = \frac{1}{5} \sum_{i=1}^{5} R_{\text{perf}, i}$$

### C. Trend Difference

$$\text{Trend Difference} = \overline{R}_{\text{last 5}} - \overline{R}_{\text{all-time}}$$

* **`↗ +X` (Green):** You are actively outperforming your long-term baseline (positive momentum).
* **`↘ -X` (Red):** You are performing below your historical baseline.

---

## 6. Division Eligibility & Official Rating Rules

Codeforces restricts rated participation based on current rating and contest division. Ineligible participations get an `(ineligible)` tag, leaving their projected delta unchanged ($\Delta = \text{null}$) while still providing an accurate **Performance Rating**.

### A. Rated range from the contest's own results (primary)
The Codeforces API has no "rated for" field, but `contest.ratingChanges` lists everyone who was actually rated, with their old rating. The engine reads the rated range from that list (already cached as the rating summary histogram, so no extra API call):

1. Bucket rated participants' old ratings by 100 (Codeforces cut-offs are multiples of 100). Let $N$ be the number of rated participants with a previous rating.
2. A boundary $b$ is a **cut-off** when the bucket just inside it is well populated and almost nobody was rated beyond it:
   $$\text{outside} \le 3\%\,N,\quad \text{inside} \ge \max(0.3\%\,N,\ 3),\quad \text{inside} \ge 5 \times \text{outside}$$
   A few people are always rated just outside the announced range (their rating changed after registration), hence "almost".
3. **Upper limit:** the lowest $b \in [1000, 2400]$ that is a cut-off (inside = $[b-100, b)$, outside = everyone $\ge b$). **Lower limit:** the highest such $b$ (inside = $[b, b+100)$, outside = everyone $< b$); none if any newcomer (old rating 0) was rated. The search window avoids the newcomer spike near 300 and the thin natural tail at the top.
4. The user is eligible when $\text{min} \le R_{\text{before}} < \text{max}$ (a missing side means no limit).

This needs at least **300** rated participants; with fewer, or before rating changes are published, the fallback below is used. Checked against real rounds, it gives e.g. Round 1142 Div. 1 $\ge 2100$, Div. 2 $1600$–$2099$, Div. 3 $< 1600$; Educational $< 2100$; Div. 4 $< 1400$; Good Bye / Global rounds unlimited.

### B. Name-based rules (fallback)

| Contest Category | Rated Eligibility Criteria | Behavior if Ineligible |
|---|---|---|
| **Div. 1** (Standalone or Parallel) | $\text{Rating} \ge 1900$ (Candidate Master+) | Unrated / Ineligible for $\text{Rating} < 1900$ |
| **Standalone Div. 2** (Post-Round 480 / May 2018) | $\text{Rating} < 2100$ (Rated for Candidate Masters) | Unrated / Ineligible for $\text{Rating} \ge 2100$ |
| **Parallel Div. 2** (when Div. 1 is held simultaneously) | $\text{Rating} < 1900$ (Candidate Masters must do Div. 1) | Unrated / Ineligible for $\text{Rating} \ge 1900$ |
| **Educational Rounds** | $\text{Rating} < 2100$ (Rated for Candidate Masters) | Unrated / Ineligible for $\text{Rating} \ge 2100$ |
| **Div. 3** | $\text{Rating} < 1600$ | Unrated / Ineligible for $\text{Rating} \ge 1600$ |
| **Div. 4** | $\text{Rating} < 1400$ | Unrated / Ineligible for $\text{Rating} \ge 1400$ |
| **Div. 1 + Div. 2 / Global Rounds** | All rated participants | Rated for all divisions |

> [!NOTE]
> Even when marked as `(ineligible)`, the contestant's pure **Performance Rating ($R_{\text{perf}}$)** is still calculated against the official standings, allowing contestants to evaluate their strength against higher-tier divisions without distorting simulated rating progression.

---

## 7. Implementation Notes & Known Approximations

### Compact contest summaries
`contest.ratingChanges` returns every participant (often 20,000+ rows). The engine needs only:
1. a **histogram** of participants' old ratings (`[rating, count]` pairs), with newcomers (`oldRating = 0`) counted separately, and
2. the **contest adjustment** (Section 3, Step 4), computed once per possible newcomer default (1400 modern / 1500 legacy).

`computeRatingSummary()` reduces the full list to that summary (a few KB) inside a background worker. Seeds rebuilt from the histogram are **bit-for-bit identical** to seeds computed from the full participant list (covered by unit tests), so predictions are unchanged while storage and CPU costs drop dramatically.

### Pending ratings
If a contest has no rating changes yet (it ended recently, or system testing is still running), the result is marked **pending** and recomputed on a later sync. A contest that still has no rating changes 3 days after it ended is treated as unrated.

### Known approximations
* **New accounts in the field (modern system, since June 2020).** Codeforces computes seeds from participants' *internal* ratings. For accounts with fewer than 6 rated contests, the internal rating is higher than the displayed one (by 900/550/300/150/50 after 1–5 contests). `contest.ratingChanges` only exposes displayed ratings and not the number of rated contests, so these participants are modelled at their displayed rating (newcomers with 0 use 1400). In fields with many new accounts (Div. 3/4) this makes the field look slightly weaker than it is, so predicted deltas and performance there can be a little **optimistic**.
* **Division eligibility** is read from each contest's rating results (Section 6A). The hand-coded name rules (Section 6B) are only a fallback for small contests or contests without published rating changes, and may not match unusual rounds.
* **Scoring simulation** reproduces standard CF and ICPC rules. Rounds with non-standard scoring (e.g. partial scores) are approximated.

The live integration test (`npm run test:live`) compares predictions against real rating changes for a sample of official contests, with a tolerance.

---

## Summary of Terms

| Term | Meaning |
|---|---|
| **Simulated Rank** | Your placing if your virtual score were slotted directly into the live contest leaderboard. |
| **Performance Rating** | The pure rating level of your performance in that round (where $\Delta = 0$). |
| **Rating Delta ($\Delta$)** | The projected rating change ($+ / -$) you would have earned had the round been official. |
| **(ineligible)** | Tag indicating rating delta is unrated because the user's rating is outside the contest division limits. |
| **Historical Baseline** | Your all-time average performance rating across all completed virtual contests. |
| **Last 5 Avg. Perf** | Your recent average performance rating, reflecting your current form today. |
