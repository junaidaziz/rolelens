-- How many messages the rolling summary already covers, so each turn only
-- summarises what is new.
ALTER TABLE "conversations" ADD COLUMN "summarized_through" INTEGER NOT NULL DEFAULT 0;
