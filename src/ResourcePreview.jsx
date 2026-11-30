import React, { useEffect, useRef, useState } from "react";

async function slideText(href, signal) {
  const { unzipSync, strFromU8 } = await import("fflate");
  const response = await fetch(href, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Presentation is unavailable.");
  let expanded = 0;
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()), {
    filter(file) {
      if (
        !/^ppt\/(?:slides\/slide\d+\.xml|presentation\.xml|_rels\/presentation\.xml\.rels)$/.test(
          file.name,
        )
      )
        return false;
      expanded += file.originalSize;
      if (expanded > 12_000_000)
        throw new Error("Presentation is too large to preview.");
      return true;
    },
  });
  const parser = new DOMParser();
  const documentOf = (name) =>
    parser.parseFromString(strFromU8(files[name]), "application/xml");
  const presentation = documentOf("ppt/presentation.xml");
  const relationships = documentOf("ppt/_rels/presentation.xml.rels");
  const targets = new Map(
    Array.from(
      relationships.getElementsByTagNameNS("*", "Relationship"),
      (node) => [node.getAttribute("Id"), node.getAttribute("Target")],
    ),
  );
  return Array.from(
    presentation.getElementsByTagNameNS("*", "sldId"),
    (slide) => {
      const target = targets.get(
        slide.getAttributeNS(
          "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
          "id",
        ),
      );
      const name = target?.startsWith("/") ? target.slice(1) : "ppt/" + target;
      if (!files[name]) return [];
      return Array.from(
        documentOf(name).getElementsByTagNameNS("*", "p"),
        (paragraph) =>
          Array.from(
            paragraph.getElementsByTagNameNS("*", "t"),
            (run) => run.textContent,
          ).join(""),
      ).filter(Boolean);
    },
  );
}

export default function ResourcePreview({ href, title, presentation, pptx }) {
  const [document, setDocument] = useState(null);
  const [slides, setSlides] = useState(null);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const canvas = useRef(null);
  const reader = useRef(null);
  const swipeStart = useRef(null);
  const count = slides?.length || document?.numPages || 0;

  useEffect(() => {
    const abort = new AbortController();
    let loading;
    async function load() {
      if (pptx) {
        const result = await slideText(href, abort.signal);
        if (!result.length) throw new Error("No slides available.");
        if (!abort.signal.aborted) setSlides(result);
        return;
      }
      const [{ getDocument, GlobalWorkerOptions }, { default: worker }] =
        await Promise.all([
          import("pdfjs-dist"),
          import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
        ]);
      if (abort.signal.aborted) return;
      GlobalWorkerOptions.workerSrc = worker;
      loading = getDocument({
        url: href,
        disableRange: true,
        disableStream: true,
        isEvalSupported: false,
      });
      const result = await loading.promise;
      if (!abort.signal.aborted) setDocument(result);
    }
    load().catch(() => {
      if (!abort.signal.aborted)
        setError(
          "Preview unavailable. Open or download the original file below.",
        );
    });
    return () => {
      abort.abort();
      loading?.destroy().catch(() => {});
    };
  }, [href, pptx]);

  useEffect(() => {
    if (!document || !canvas.current || !reader.current) return;
    let active = true;
    let task;
    const target = canvas.current;
    const width = reader.current.clientWidth;
    setText("");
    async function render() {
      const current = await document.getPage(page);
      if (!active) return;
      const original = current.getViewport({ scale: 1 });
      const scale = Math.min(
        2.5,
        (width / original.width) * Math.min(2, window.devicePixelRatio || 1),
      );
      const viewport = current.getViewport({ scale });
      target.width = Math.ceil(viewport.width);
      target.height = Math.ceil(viewport.height);
      task = current.render({ canvas: target, viewport });
      await task.promise;
      const content = await current.getTextContent();
      if (active)
        setText(
          content.items
            .map((item) => item.str)
            .filter(Boolean)
            .join(" "),
        );
    }
    render().catch(() => {
      if (active)
        setError(
          "Page preview unavailable. Open or download the original file below.",
        );
    });
    return () => {
      active = false;
      task?.cancel();
    };
  }, [document, page]);

  function change(step) {
    setPage((value) => Math.max(1, Math.min(count, value + step)));
  }

  if (error)
    return (
      <section className="document-reader" ref={reader} aria-label={title}>
        <p role="status">{error}</p>
      </section>
    );
  const label = presentation ? "Slide" : "Page";
  return (
    <section className="document-reader" ref={reader} aria-label={title}>
      {!count && <p role="status">Loading preview…</p>}
      {!!count && (
        <div className="reader-controls row between gap">
          <button
            type="button"
            className="button secondary"
            disabled={page === 1}
            onClick={() => change(-1)}
          >
            Previous
          </button>
          <span role="status">
            {label} {page} of {count}
          </span>
          <button
            type="button"
            className="button secondary"
            disabled={page === count}
            onClick={() => change(1)}
          >
            Next
          </button>
        </div>
      )}
      <div
        className="reader-page"
        onTouchStart={(event) => {
          swipeStart.current = [
            event.touches[0].clientX,
            event.touches[0].clientY,
          ];
        }}
        onTouchEnd={(event) => {
          if (!presentation || count < 2 || !swipeStart.current) return;
          const [x, y] = swipeStart.current;
          swipeStart.current = null;
          const touch = event.changedTouches[0];
          const dx = touch.clientX - x;
          if (
            Math.abs(dx) > 50 &&
            Math.abs(dx) > Math.abs(touch.clientY - y) * 1.5
          )
            change(dx < 0 ? 1 : -1);
        }}
      >
        {document && (
          <canvas
            key={page}
            ref={canvas}
            role="img"
            aria-label={text || label + " " + page}
          />
        )}
        {slides && (
          <div className="presentation-text">
            <small>
              Slide text preview. Download the presentation for its original
              layout and media.
            </small>
            {slides[page - 1].length ? (
              slides[page - 1].map((line, index) => <p key={index}>{line}</p>)
            ) : (
              <p>This slide contains no readable text.</p>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
