-- Embeddings are deterministic for a given model and text, so identical
-- inputs are embedded once. The key is a hash: no document text is stored here.
CREATE TABLE "embedding_cache" (
    "key" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "embedding" vector(1024) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "embedding_cache_pkey" PRIMARY KEY ("key")
);
