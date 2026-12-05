"""Skip percent decoding for plain image references."""

from alembic import op

revision = "20261205imgdecode1"
down_revision = "20261205b7lineage1"
branch_labels = None
depends_on = None


_IMAGE_REFERENCE_TEXT = r"""
CREATE OR REPLACE FUNCTION koma_internal.image_reference_text(value text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE result text := ''; position integer := 1; chunk text; code integer;
BEGIN
 {plain_path}
 WHILE position <= length(COALESCE(value, '')) LOOP
   chunk := substring(value FROM position FOR 3);
   IF chunk ~ '^%[0-9A-Fa-f]{{2}}$' THEN
     code := ('x' || substring(chunk FROM 2))::bit(8)::integer;
     -- Canonical filenames are ASCII; leave non-ASCII/NUL escapes opaque.
     IF code BETWEEN 1 AND 127 THEN
       result := result || chr(code); position := position + 3; CONTINUE;
     END IF;
   END IF;
   result := result || substring(value FROM position FOR 1); position := position + 1;
 END LOOP;
 RETURN result;
END $$;
"""


def upgrade():
    if op.get_bind().dialect.name == "postgresql":
        op.execute(_IMAGE_REFERENCE_TEXT.format(
            plain_path="IF strpos(COALESCE(value, ''), '%') = 0 THEN RETURN COALESCE(value, ''); END IF;",
        ))


def downgrade():
    if op.get_bind().dialect.name == "postgresql":
        op.execute(_IMAGE_REFERENCE_TEXT.format(plain_path=""))
