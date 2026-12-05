# Retrieval evaluation

Embedding model: `voyage-3.5` · 20 questions · 7 documents · k = 8

| Chunking | Search | Recall@8 | MRR | Questions with a miss |
|---|---|---|---|---|
| section | hybrid | 100% | 0.86 | - |
| section | vector | 100% | 0.86 | - |
| section | keyword | 90% | 0.75 | R04, R18 |
| fixed | hybrid | 100% | 0.95 | - |
| fixed | vector | 100% | 0.93 | - |
| fixed | keyword | 95% | 0.95 | R04 |

Recall@8: share of expected passages among the passages sent to the model.
MRR: mean of 1 / rank of the first expected passage among all candidates.