import "./site.css";

/** Clips load and play only while they are on screen. */
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const watch = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      const video = target as HTMLVideoElement;
      if (isIntersecting && !calm.matches) void video.play().catch(() => (video.controls = true));
      else video.pause();
    }
  },
  { rootMargin: "120px" },
);
for (const video of document.querySelectorAll("video")) {
  if (calm.matches) video.controls = true;
  watch.observe(video);
}

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  const label = button.querySelector(".copy-label")!;
  const before = label.textContent;
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(button.dataset.copy!);
    label.textContent = "Copied";
    window.setTimeout(() => (label.textContent = before), 1500);
  });
}

/** The page is readable before PDF.js, which is most of the download, has arrived. */
const host = document.querySelector<HTMLElement>("#sandbox")!;
try {
  const [{ createRoot }, { createElement }, { Sandbox }] = await Promise.all([import("react-dom/client"), import("react"), import("./Sandbox")]);
  createRoot(host).render(createElement(Sandbox));
} catch (error) {
  console.error(error);
  host.querySelector(".waiting")!.textContent = "The live comparison could not load. Try reloading the page.";
}
