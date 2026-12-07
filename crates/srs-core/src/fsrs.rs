//! FSRS-6 DSR equations and deterministic learning-step scheduling.

use crate::models::*;
use crate::{Result, invalid};

pub const DEFAULT_WEIGHTS: [f64; 21] = [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
    0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
];
pub(crate) const MINUTE: i64 = 60_000;
pub(crate) const DAY: i64 = 86_400_000;
pub(crate) const MAX_TIME: i64 = 8_640_000_000_000_000;

const WEIGHT_BOUNDS: [(f64, f64); 21] = [
    (0.001, 100.0),
    (0.001, 100.0),
    (0.001, 100.0),
    (0.001, 100.0),
    (1.0, 10.0),
    (0.001, 4.0),
    (0.001, 4.0),
    (0.001, 0.75),
    (0.0, 4.5),
    (0.0, 0.8),
    (0.001, 3.5),
    (0.001, 5.0),
    (0.001, 0.25),
    (0.001, 0.9),
    (0.0, 4.0),
    (0.0, 1.0),
    (1.0, 6.0),
    (0.0, 2.0),
    (0.0, 2.0),
    (0.0, 0.8),
    (0.1, 0.8),
];

impl Default for SrsParams {
    fn default() -> Self {
        Self {
            desired_retention: 0.90,
            daily_new_limit: 20,
            daily_review_limit: 80,
            learning_steps_min: vec![1.0, 10.0],
            relearning_steps_min: vec![10.0],
            max_interval_days: 365,
            rollover_hour: 4,
            weights: DEFAULT_WEIGHTS,
        }
    }
}

impl SrsParams {
    pub fn validate(&self) -> Result<()> {
        if !(0.70..=0.99).contains(&self.desired_retention)
            || self.rollover_hour > 23
            || !(1..=36_500).contains(&self.max_interval_days)
        {
            return Err(invalid(
                "invalid desired retention, maximum interval or rollover hour",
            ));
        }
        let max_step = MAX_TIME as f64 / MINUTE as f64 / 1.5;
        for &step in self
            .learning_steps_min
            .iter()
            .chain(&self.relearning_steps_min)
        {
            if !(1.0 / MINUTE as f64..=max_step).contains(&step) {
                return Err(invalid(
                    "learning steps must be positive, representable minute durations",
                ));
            }
        }
        for (index, (&weight, (min, max))) in self.weights.iter().zip(WEIGHT_BOUNDS).enumerate() {
            if !(min..=max).contains(&weight) {
                return Err(invalid(format!("weight {index} must be in [{min}, {max}]")));
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MemoryState {
    pub stability: f64,
    pub difficulty: f64,
}

fn factor(decay: f64) -> f64 {
    (-0.9_f64.ln() / decay).exp_m1()
}

pub fn retrievability(stability: f64, elapsed_days: f64, decay: f64) -> f64 {
    (1.0 + factor(decay) * elapsed_days / stability).powf(-decay)
}

pub fn interval_days(stability: f64, retention: f64, decay: f64) -> f64 {
    stability * (-retention.ln() / decay).exp_m1() / factor(decay)
}

/// FSRS-6 memory transition using whole elapsed days and the official weight order.
pub fn next_memory(
    previous: Option<MemoryState>,
    rating: Rating,
    elapsed_days: u64,
    w: &[f64; 21],
) -> MemoryState {
    let grade = u8::from(rating);
    let initial_difficulty = |grade: u8| w[4] - (w[5] * f64::from(grade - 1)).exp_m1();
    let Some(MemoryState {
        stability: s,
        difficulty: d,
    }) = previous
    else {
        return MemoryState {
            stability: w[usize::from(grade - 1)],
            difficulty: initial_difficulty(grade).clamp(1.0, 10.0),
        };
    };

    let delta = -w[6] * (f64::from(grade) - 3.0);
    let damped = d + delta * (10.0 - d) / 9.0;
    let difficulty = (w[7] * initial_difficulty(4) + (1.0 - w[7]) * damped).clamp(1.0, 10.0);
    let stability = if elapsed_days == 0 {
        let gain = (w[17] * (f64::from(grade) - 3.0 + w[18])).exp() * s.powf(-w[19]);
        s * if rating == Rating::Again {
            gain
        } else {
            gain.max(1.0)
        }
    } else {
        let forgetting = 1.0 - retrievability(s, elapsed_days as f64, w[20]);
        if rating == Rating::Again {
            let lapse =
                w[11] * d.powf(-w[12]) * (w[13] * s.ln_1p()).exp_m1() * (w[14] * forgetting).exp();
            lapse.min(s * (-w[17] * w[18]).exp())
        } else {
            let modifier = match rating {
                Rating::Hard => w[15],
                Rating::Easy => w[16],
                _ => 1.0,
            };
            let gain = w[8].exp() * (11.0 - d) * s.powf(-w[9]) * (w[10] * forgetting).exp_m1();
            s * (1.0 + gain * modifier)
        }
    };
    MemoryState {
        stability: stability.clamp(0.001, 36_500.0),
        difficulty,
    }
}

pub(crate) fn check_time(time: Timestamp) -> Result<()> {
    if !(-MAX_TIME..=MAX_TIME).contains(&time) {
        return Err(invalid("timestamp is outside the Unix millisecond range"));
    }
    Ok(())
}

/// Calculates a deterministic next review for a card and validated parameters.
pub fn schedule(
    card: &Card,
    rating: Rating,
    now: Timestamp,
    params: &SrsParams,
) -> Result<IntervalPreview> {
    check_time(now)?;
    if card.status == CardStatus::Graduated {
        return Err(invalid("graduated group must be reactivated first"));
    }
    let previous = card.last_review_at.map(|_| MemoryState {
        stability: card.stability,
        difficulty: card.difficulty,
    });
    let elapsed = now - card.last_review_at.unwrap_or(now);
    if elapsed < 0 {
        return Err(invalid("review precedes the last review"));
    }
    let memory = next_memory(previous, rating, (elapsed / DAY) as u64, &params.weights);
    let days = interval_days(
        memory.stability,
        params.desired_retention,
        params.weights[20],
    )
    .round()
    .clamp(1.0, f64::from(params.max_interval_days)) as i64;
    let step = learning_step(card, rating, params);
    let (status, step_index, duration, interval_minutes, text) = match step {
        Some((status, index, minutes)) => {
            let duration = (minutes * MINUTE as f64).round() as i64;
            let minutes = duration as f64 / MINUTE as f64;
            let text = format!("{minutes:.5}");
            (
                status,
                Some(index),
                duration,
                Some(minutes),
                format!("{} 分钟", text.trim_end_matches('0').trim_end_matches('.')),
            )
        }
        None => (
            CardStatus::Review,
            None,
            days * DAY,
            None,
            format!("{days} 天"),
        ),
    };
    let due_at = now + duration;
    check_time(due_at)?;
    Ok(IntervalPreview {
        rating,
        due_at,
        interval_minutes,
        scheduled_days: duration as f64 / DAY as f64,
        text,
        status,
        step_index,
        stability: memory.stability,
        difficulty: memory.difficulty,
    })
}

fn learning_step(
    card: &Card,
    rating: Rating,
    params: &SrsParams,
) -> Option<(CardStatus, u64, f64)> {
    if rating == Rating::Easy || (card.status == CardStatus::Review && rating != Rating::Again) {
        return None;
    }
    let relearn = matches!(card.status, CardStatus::Review | CardStatus::Relearning)
        || card.step_mode == Some(CardStatus::Relearning);
    let (status, steps) = if relearn {
        (CardStatus::Relearning, &params.relearning_steps_min)
    } else {
        (CardStatus::Learning, &params.learning_steps_min)
    };
    let index = match rating {
        Rating::Again => 0,
        Rating::Hard => card.step_index.unwrap_or(0),
        Rating::Good => card.step_index.unwrap_or(0).saturating_add(1),
        Rating::Easy => return None,
    };
    let minutes = *steps.get(usize::try_from(index).ok()?)?;
    let minutes = if rating == Rating::Hard && index == 0 {
        steps
            .get(1)
            .map_or(minutes * 1.5, |second| (minutes + second) / 2.0)
    } else {
        minutes
    };
    Some((status, index, minutes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn near(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-10, "{a} != {b}");
    }

    #[test]
    fn default_initial_stabilities_and_curve() {
        let w = &DEFAULT_WEIGHTS;
        for (rating, expected) in Rating::ALL.into_iter().zip([0.212, 1.2931, 2.3065, 8.2956]) {
            near(next_memory(None, rating, 0, w).stability, expected);
        }
        near(retrievability(2.5, 2.5, w[20]), 0.9);
        near(interval_days(8.2956, 0.9, w[20]), 8.2956);
    }

    #[test]
    fn same_day_recall_and_lapse_golden_values() {
        let initial = Some(MemoryState {
            stability: 5.0,
            difficulty: 4.0,
        });
        let w = &DEFAULT_WEIGHTS;
        near(next_memory(initial, Rating::Hard, 0, w).stability, 5.0);
        near(next_memory(initial, Rating::Good, 0, w).stability, 5.0);
        near(
            next_memory(initial, Rating::Easy, 0, w).stability,
            8.129609559916112,
        );
        near(
            next_memory(initial, Rating::Good, 5, w).stability,
            19.421764827839333,
        );
        near(
            next_memory(initial, Rating::Again, 5, w).stability,
            0.9666560296557977,
        );
        near(
            next_memory(initial, Rating::Good, 5, w).difficulty,
            3.9912283692968384,
        );
    }
}
