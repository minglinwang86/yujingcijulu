//! Wire models shared by SQLite, the scheduler, and future command adapters.

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub type Timestamp = i64; // Unix milliseconds, matching the HTML engine.
pub const LEGACY_COURSE_ID: &str = "it_daily_b1_v01";

macro_rules! named_enum {
    ($name:ident { $($variant:ident => $value:literal),+ }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
        pub enum $name { $(#[serde(rename = $value)] $variant),+ }
        impl $name {
            pub const fn as_str(self) -> &'static str {
                match self { $(Self::$variant => $value),+ }
            }
        }
    };
}

named_enum!(CardType { Group => "group", Sentence => "sentence", Word => "word" });
named_enum!(CardStatus {
    New => "new", Learning => "learning", Review => "review",
    Relearning => "relearning", Graduated => "graduated"
});
named_enum!(NotebookMode { Mixed => "mixed", Word => "word", Sentence => "sentence" });

impl CardType {
    const fn code(self) -> char {
        match self {
            Self::Group => 'g',
            Self::Sentence => 's',
            Self::Word => 'w',
        }
    }
}

impl NotebookMode {
    pub fn accepts(self, kind: CardType) -> bool {
        self == Self::Mixed || self.as_str() == kind.as_str()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u8", into = "u8")]
pub enum Rating {
    Again = 1,
    Hard = 2,
    Good = 3,
    Easy = 4,
}
impl Rating {
    pub const ALL: [Self; 4] = [Self::Again, Self::Hard, Self::Good, Self::Easy];
}
impl From<Rating> for u8 {
    fn from(value: Rating) -> Self {
        value as Self
    }
}
impl TryFrom<u8> for Rating {
    type Error = &'static str;
    fn try_from(value: u8) -> std::result::Result<Self, Self::Error> {
        Self::ALL
            .into_iter()
            .find(|rating| u8::from(*rating) == value)
            .ok_or("rating must be between 1 and 4")
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SrsParams {
    pub desired_retention: f64,
    pub daily_new_limit: u32,
    pub daily_review_limit: u32,
    pub learning_steps_min: Vec<f64>,
    pub relearning_steps_min: Vec<f64>,
    pub max_interval_days: u32,
    pub rollover_hour: u32,
    pub weights: [f64; 21],
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub manifest: Value,
    pub installed_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedSentence {
    pub module_id: String,
    pub scene_id: String,
    pub group_id: String,
    pub sentence_id: String,
    pub it: String,
    pub zh: String,
    #[serde(default)]
    pub grammar_tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedSentence {
    pub course_id: String,
    #[serde(flatten)]
    pub sentence: IndexedSentence,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterState {
    pub studied: bool,
    pub user_note: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CardRef {
    pub course_id: String,
    pub module_id: String,
    pub card_type: CardType,
    pub ref_id: String,
    #[serde(default = "object")]
    pub meta: Value,
    #[serde(default)]
    pub sibling_group_id: Option<String>,
}

pub(crate) fn object() -> Value {
    serde_json::json!({})
}

impl CardRef {
    pub fn card_id(&self) -> String {
        format!(
            "{}:{}:{}:{}",
            self.course_id,
            self.module_id,
            self.card_type.code(),
            self.ref_id
        )
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupInput {
    pub module_id: String,
    pub group_id: String,
    pub sentence_ids: Vec<String>,
    #[serde(default = "object")]
    pub meta: Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub card_id: String,
    #[serde(flatten)]
    pub reference: CardRef,
    pub sentence_ids: Vec<String>,
    pub status: CardStatus,
    pub resume_status: Option<CardStatus>,
    pub step_index: Option<u64>,
    pub step_mode: Option<CardStatus>,
    pub due_at: Option<Timestamp>,
    pub last_review_at: Option<Timestamp>,
    pub stability: f64,
    pub difficulty: f64,
    pub revision: u64,
}

impl Card {
    pub fn new(reference: CardRef) -> Self {
        Self {
            card_id: reference.card_id(),
            reference,
            sentence_ids: Vec::new(),
            status: CardStatus::New,
            resume_status: None,
            step_index: None,
            step_mode: None,
            due_at: None,
            last_review_at: None,
            stability: 0.0,
            difficulty: 0.0,
            revision: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntervalPreview {
    pub rating: Rating,
    pub due_at: Timestamp,
    pub interval_minutes: Option<f64>,
    pub scheduled_days: f64,
    pub text: String,
    pub status: CardStatus,
    pub step_index: Option<u64>,
    pub stability: f64,
    pub difficulty: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupProgress {
    pub total: usize,
    pub passed_count: usize,
    pub remaining_ids: Vec<String>,
    pub all_passed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notebook {
    pub notebook_id: String,
    pub name: String,
    pub mode: NotebookMode,
    pub course_id: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueFilter {
    pub course_id: Option<String>,
    pub notebook_id: Option<String>,
    pub card_type: Option<CardType>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DueQueue {
    pub cards: Vec<Card>,
    pub due_count: usize,
    pub new_count: usize,
    pub learning_count: usize,
    pub review_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyReviews {
    pub date: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub today_reviewed: usize,
    pub today_new: usize,
    pub today_review_cards: usize,
    pub passed_count: usize,
    pub streak: usize,
    pub daily_reviews: Vec<DailyReviews>,
}
