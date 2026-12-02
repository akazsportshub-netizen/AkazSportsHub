-- Push notifications: the phones a person is signed in on, and a PUSH channel in the message outbox.

CREATE TABLE device_tokens (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token         text NOT NULL UNIQUE,                 -- the FCM registration token; one phone has one
  platform      text NOT NULL CHECK (platform IN ('android','ios','web')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_tokens_user_idx ON device_tokens (user_id, last_seen_at DESC);

-- A push has no phone number and carries a title; everything else about the outbox stays as it was.
ALTER TABLE notifications_outbox DROP CONSTRAINT notifications_outbox_channel_check;
ALTER TABLE notifications_outbox ADD CONSTRAINT notifications_outbox_channel_check CHECK (channel IN ('WHATSAPP','SMS','PUSH'));
ALTER TABLE notifications_outbox ALTER COLUMN to_phone DROP NOT NULL;
ALTER TABLE notifications_outbox ADD COLUMN title text;
ALTER TABLE notifications_outbox ADD CONSTRAINT notifications_outbox_phone_matches_channel CHECK ((channel = 'PUSH') = (to_phone IS NULL));
