-- One answer at a time per conversation, enforced in the database so it holds
-- across API instances. It is a lease, not a flag: if the instance writing the
-- answer dies, the lease expires and the conversation is usable again.
ALTER TABLE "conversations" ADD COLUMN "generating_until" TIMESTAMPTZ;
