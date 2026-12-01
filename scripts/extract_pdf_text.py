import argparse
import json
from pathlib import Path

import pdfplumber
import pypdf


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    input_path = Path(args.input)
    output_path = Path(args.output)
    page_texts = []
    with pdfplumber.open(input_path) as document:
        for page in document.pages:
            page_texts.append(page.extract_text() or "")
    text = "\n\f\n".join(page_texts)
    output_path.write_text(text, encoding="utf-8", newline="\n")
    print(json.dumps({
        "engine": "pdfplumber",
        "engineVersion": pdfplumber.__version__,
        "parserVersion": pypdf.__version__,
        "pageCount": len(page_texts),
        "pagesWithText": sum(1 for value in page_texts if value.strip()),
        "pageCharacterCounts": [len(value) for value in page_texts],
        "characterCount": len(text),
        "ocrPerformed": False,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
