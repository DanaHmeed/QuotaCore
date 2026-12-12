ALTER TABLE usage_counters
ADD COLUMN reserved_units BIGINT NOT NULL DEFAULT 0
    CHECK (reserved_units >= 0);

CREATE TABLE usage_reservations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id UUID NOT NULL REFERENCES accounts(id),
    user_id UUID NOT NULL,
    request_id VARCHAR(150) NOT NULL,
    month_start DATE NOT NULL,
    reserved_units BIGINT NOT NULL CHECK (reserved_units > 0),
    committed_units BIGINT
        CHECK (committed_units > 0 AND committed_units <= reserved_units),
    status VARCHAR(20) NOT NULL
        CHECK (status IN ('pending', 'committed', 'released', 'expired', 'rejected')),
    rejection_scope VARCHAR(20)
        CHECK (rejection_scope IN ('account', 'user')),
    rejection_rule VARCHAR(50),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,

    UNIQUE (account_id, request_id),
    FOREIGN KEY (account_id, user_id) REFERENCES users(account_id, id),
    CHECK ((status = 'committed') = (committed_units IS NOT NULL)),
    CHECK ((status = 'rejected') = (rejection_scope IS NOT NULL)),
    CHECK ((status = 'rejected') = (rejection_rule IS NOT NULL))
);

CREATE INDEX idx_pending_reservations
ON usage_reservations (account_id, expires_at)
WHERE status = 'pending';