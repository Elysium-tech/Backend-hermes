ALTER TABLE "Guild" ADD COLUMN "slug" TEXT;

WITH "Normalized" AS (
  SELECT
    "id",
    trim(
      both '-' from regexp_replace(
        lower(
          translate(
            "name",
            'áàâãäåéèêëíìîïóòôõöúùûüçñýÿÁÀÂÃÄÅÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑÝ',
            'aaaaaaeeeeiiiiooooouuuucnyyAAAAAAEEEEIIIIOOOOOUUUUCNY'
          )
        ),
        '[^a-z0-9]+',
        '-',
        'g'
      )
    ) AS "base"
  FROM "Guild"
)
UPDATE "Guild" AS g
SET "slug" = (
  COALESCE(
    NULLIF(trim(both '-' from left(n."base", 40)), ''),
    'servidor'
  ) || '-' || substr(md5(g."id"), 1, 6)
)
FROM "Normalized" AS n
WHERE g."id" = n."id";

ALTER TABLE "Guild" ALTER COLUMN "slug" SET NOT NULL;

CREATE UNIQUE INDEX "Guild_slug_key" ON "Guild"("slug");
