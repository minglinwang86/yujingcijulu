CREATE TABLE review_undo (
    id INTEGER PRIMARY KEY CHECK(id=1),
    event_id TEXT NOT NULL REFERENCES revlog ON DELETE CASCADE,
    previous_card_json TEXT NOT NULL CHECK(json_valid(previous_card_json))
) STRICT;
