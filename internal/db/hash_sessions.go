package db

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
)

// hashSessions is migrations/postgres/00069_hash_sessions.sql for SQLite,
// which has no sha256.
func hashSessions(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, "SELECT id FROM sessions")
	if err != nil {
		return err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		sum := sha256.Sum256([]byte(id))
		if _, err := tx.ExecContext(ctx, "UPDATE sessions SET id = ? WHERE id = ?", hex.EncodeToString(sum[:]), id); err != nil {
			return err
		}
	}
	return nil
}
