import "./site.css";
import { copyDemo } from "./copyDemo";

/** Vercel counts visits on ondrejpulc.com. Copies of the page elsewhere, such as github.io, have no counter to load. */
if (/(^|\.)ondrejpulc\.com$/.test(location.hostname)) {
  const counter = document.createElement("script");
  counter.src = "/_vercel/insights/script.js";
  document.head.append(counter);
}

/** Clips load and play only while they are on screen. They are pictures that move, so they never get buttons. */
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const onScreen = new Set<HTMLVideoElement>();
const play = () => {
  if (calm.matches || document.hidden) return;
  // Play fails when a clip leaves the screen before it loads, and in Low Power Mode. The still stays until the next try.
  for (const video of onScreen) if (video.paused) void video.play().catch(() => {});
};
const watch = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      const video = target as HTMLVideoElement;
      if (isIntersecting) onScreen.add(video);
      else {
        onScreen.delete(video);
        video.pause();
      }
    }
    play();
  },
  { rootMargin: "120px" },
);
for (const video of document.querySelectorAll("video")) {
  for (const change of ["playing", "pause"]) video.addEventListener(change, () => video.classList.toggle("moving", !video.paused));
  watch.observe(video);
}
// Coming back to the tab, and the first touch: the moment a phone in Low Power Mode allows clips to start.
document.addEventListener("visibilitychange", play);
document.addEventListener("pointerup", play);
document.addEventListener("touchend", play);
calm.addEventListener("change", () => {
  if (calm.matches) for (const video of onScreen) video.pause();
  else play();
});

for (const button of document.querySelectorAll<HTMLButtonElement>("[data-copy]")) {
  const label = button.querySelector(".copy-label")!;
  const before = label.textContent;
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(button.dataset.copy!);
    label.textContent = "Copied";
    button.toggleAttribute("data-copied", true);
    window.setTimeout(() => {
      label.textContent = before;
      button.removeAttribute("data-copied");
    }, 1500);
  });
}

copyDemo(document.querySelector<HTMLElement>("#copy-demo")!, [...document.querySelectorAll<HTMLButtonElement>("[data-show]")]);

/** One black GitHub button on screen at a time: the hero's, then the navbar's once the hero's has scrolled under it. */
const navGithub = document.querySelector("#nav-github")!;
new IntersectionObserver(([hero]) => navGithub.classList.toggle("button-dark", !hero.isIntersecting), { rootMargin: "-56px 0px 0px" }).observe(document.querySelector("#hero-github")!);

/** The page is readable before PDF.js, which is most of the download, has arrived. */
const host = document.querySelector<HTMLElement>("#sandbox")!;
try {
  const [{ createRoot }, { createElement }, { Sandbox }] = await Promise.all([import("react-dom/client"), import("react"), import("./Sandbox")]);
  createRoot(host).render(createElement(Sandbox));
} catch (error) {
  console.error(error);
  host.querySelector(".waiting")!.textContent = "The live comparison could not load. Try reloading the page.";
}
