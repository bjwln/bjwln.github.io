from __future__ import annotations

import re
from collections import Counter
from typing import Any


QUERY_ALIAS_GROUPS = (
    (
        "paper",
        "papers",
        "article",
        "articles",
        "study",
        "studies",
        "publication",
        "publications",
        "论文",
        "文章",
        "文献",
        "研究",
    ),
    (
        "method",
        "methods",
        "methodology",
        "methodologies",
        "approach",
        "approaches",
        "strategy",
        "strategies",
        "algorithm",
        "algorithms",
        "方法",
        "策略",
        "算法",
    ),
    (
        "result",
        "results",
        "finding",
        "findings",
        "conclusion",
        "conclusions",
        "结果",
        "发现",
        "结论",
    ),
    (
        "population",
        "participants",
        "patients",
        "人群",
        "研究对象",
        "患者",
    ),
    (
        "intervention",
        "treatment",
        "exposure",
        "干预",
        "暴露",
        "治疗",
    ),
    (
        "comparator",
        "control",
        "baseline",
        "对照",
        "比较",
        "基线",
    ),
    (
        "outcome",
        "endpoint",
        "结局",
        "终点",
    ),
    (
        "limitation",
        "limitations",
        "weakness",
        "weaknesses",
        "局限",
        "不足",
        "限制",
    ),
    (
        "accuracy",
        "performance",
        "effectiveness",
        "efficiency",
        "准确率",
        "性能",
        "效果",
        "效率",
    ),
    (
        "data",
        "dataset",
        "datasets",
        "数据",
        "数据集",
    ),
    (
        "application",
        "context",
        "setting",
        "project",
        "场景",
        "应用",
        "项目",
    ),
)


def expand_retrieval_query(query: str) -> str:
    normalized = str(query or "").lower()
    additions: list[str] = []
    for aliases in QUERY_ALIAS_GROUPS:
        if any(alias.lower() in normalized for alias in aliases):
            additions.extend(aliases)
    return " ".join(dict.fromkeys([str(query or "").strip(), *additions])).strip()


def tokenize(text: str) -> list[str]:
    tokens = re.findall(r"[a-zA-Z][a-zA-Z0-9_-]+|\d+(?:\.\d+)?", text.lower())
    cjk_chars = re.findall(r"[\u4e00-\u9fff]", text)
    tokens.extend(cjk_chars)
    tokens.extend(f"{a}{b}" for a, b in zip(cjk_chars, cjk_chars[1:]))
    return [token for token in tokens if token]


class BM25Index:
    def __init__(self, chunks: list[dict[str, Any]]):
        self.chunks = chunks
        self.tokenized = [tokenize(chunk.get("text", "")) for chunk in chunks]
        self.doc_lengths = [len(tokens) for tokens in self.tokenized]
        self.average_length = (
            sum(self.doc_lengths) / len(self.doc_lengths) if self.doc_lengths else 1.0
        )
        self.term_counts = [Counter(tokens) for tokens in self.tokenized]
        document_frequency = Counter()
        for counts in self.term_counts:
            document_frequency.update(counts.keys())
        self.document_frequency = document_frequency

    def search(self, query: str, top_k: int = 8) -> list[dict[str, Any]]:
        if not self.chunks:
            return []
        query_tokens = tokenize(query)
        if not query_tokens:
            return []
        k1 = 1.5
        b = 0.75
        scores = []
        for index, term_counts in enumerate(self.term_counts):
            score = 0.0
            length = self.doc_lengths[index] or 1
            for token in query_tokens:
                frequency = term_counts.get(token, 0)
                if not frequency:
                    continue
                df = self.document_frequency.get(token, 0)
                idf = math_log(
                    (len(self.chunks) - df + 0.5) / (df + 0.5) + 1.0
                )
                score += idf * (
                    frequency * (k1 + 1)
                    / (frequency + k1 * (1 - b + b * length / self.average_length))
                )
            if score > 0:
                scores.append((score, index))
        scores.sort(reverse=True)
        results = []
        for score, index in scores[:top_k]:
            chunk = dict(self.chunks[index])
            chunk["score"] = round(score, 4)
            results.append(chunk)
        return results


def math_log(value: float) -> float:
    import math

    return math.log(max(value, 1e-12))


def format_context(chunks: list[dict[str, Any]]) -> str:
    blocks = []
    for chunk in chunks:
        document_id = chunk.get("document_id", "unknown")
        page = chunk.get("page", "?")
        blocks.append(
            f"[SOURCE: {document_id} | PAGE: {page}]\n{chunk.get('text', '').strip()}"
        )
    return "\n\n".join(blocks)


def normalize_for_match(text: str) -> str:
    return re.sub(r"[\s，。；：、,.:;()（）\[\]{}\"'“”‘’-]+", "", text or "").lower()


def _canonical_source_ref(source_ref: str) -> str:
    value = str(source_ref or "").strip()
    if "#" not in value:
        return value
    document_id, page = value.rsplit("#", 1)
    page = page.strip()
    if page.lower().startswith("p"):
        page = page[1:].strip()
    return f"{document_id}#p{page}" if page else value


def validate_evidence(
    evidence: list[dict[str, Any]], retrieved: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    source_map = {
        _canonical_source_ref(
            f"{chunk.get('document_id', '')}#p{chunk.get('page', '')}"
        ): chunk
        for chunk in retrieved
    }
    document_map = {
        str(chunk.get("document_id", "")): chunk
        for chunk in retrieved
        if chunk.get("document_id")
    }
    page_texts: dict[str, list[str]] = {}
    for chunk in retrieved:
        source_ref = _canonical_source_ref(
            f"{chunk.get('document_id', '')}#p{chunk.get('page', '')}"
        )
        page_texts.setdefault(source_ref, []).append(chunk.get("text", ""))

    validated = []
    for item in evidence if isinstance(evidence, list) else []:
        raw_source_ref = str(item.get("source_ref", "")).strip()
        source_ref = _canonical_source_ref(raw_source_ref)
        quote = str(item.get("quote", "")).strip()
        normalized_quote = normalize_for_match(quote)
        chunk = source_map.get(source_ref)
        quote_found = bool(quote) and normalized_quote in normalize_for_match(
            chunk.get("text", "") if chunk else ""
        )
        if quote and not quote_found:
            for candidate_ref, texts in page_texts.items():
                if normalized_quote in normalize_for_match(" ".join(texts)):
                    chunk = source_map.get(candidate_ref)
                    source_ref = candidate_ref
                    quote_found = True
                    break
        if not chunk:
            document_id = str(item.get("document_id", "")).strip()
            if not document_id and "#" in raw_source_ref:
                document_id = raw_source_ref.rsplit("#", 1)[0].strip()
            chunk = document_map.get(document_id)
        if not chunk:
            possible = [
                value
                for key, value in source_map.items()
                if str(item.get("document_id", "")) and item.get("document_id") in key
            ]
            chunk = possible[0] if possible else None
        if not quote_found:
            quote_found = bool(quote) and normalized_quote in normalize_for_match(
                chunk.get("text", "") if chunk else ""
            )
        validated.append(
            {
                "source_ref": source_ref if chunk else raw_source_ref,
                "quote": quote,
                "page": chunk.get("page") if chunk else item.get("page"),
                "verified_in_context": quote_found,
                "note": (
                    "引用片段可在检索上下文中找到"
                    if quote_found
                    else "未能回查到该片段，需人工打开原文确认"
                ),
            }
        )
    return validated

