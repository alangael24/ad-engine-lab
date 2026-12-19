import { startDirectCheckout } from './direct-checkout.js';

const shell = document.querySelector("[data-video-shell]");
const video = document.querySelector("[data-hero-video]");

if (shell && video) {
  const playVideo = async () => {
    try {
      video.muted = false;
      await video.play();
      shell.classList.add("is-playing");
    } catch {
      video.muted = true;
      await video.play().catch(() => {});
      shell.classList.add("is-playing");
    }
  };

  shell.addEventListener("click", playVideo);
  shell.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    playVideo();
  });
}

const observer = new IntersectionObserver(
  (entries) => {
    entries.forEach((entry) => {
      const media = entry.target;
      if (entry.isIntersecting) media.play().catch(() => {});
      else media.pause();
    });
  },
  { rootMargin: "180px 0px", threshold: 0.01 },
);

document.querySelectorAll(".cr-video-card video").forEach((media) => {
  observer.observe(media);
});

const planLinks = [...document.querySelectorAll("[data-direct-plan]")];
const errorEl = document.querySelector("#cr-checkout-error");
let checkoutBusy = false;

function restorePlanButtons() {
  checkoutBusy = false;
  planLinks.forEach((el) => {
    if (el.dataset.originalLabel) el.textContent = el.dataset.originalLabel;
    el.removeAttribute("aria-disabled");
    el.style.pointerEvents = "";
    el.style.opacity = "";
  });
}

planLinks.forEach((el) => {
  el.dataset.originalLabel = el.textContent.trim();
  el.addEventListener("click", async (event) => {
    const plan = el.dataset.directPlan;
    if (!plan) return;
    event.preventDefault();
    if (checkoutBusy) return;
    checkoutBusy = true;
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = "";
    }
    planLinks.forEach((btn) => {
      btn.setAttribute("aria-disabled", "true");
      btn.style.pointerEvents = "none";
      if (btn !== el) btn.style.opacity = "0.65";
    });
    el.textContent = "Abriendo Mercado Pago…";
    try {
      await startDirectCheckout(plan);
    } catch (error) {
      restorePlanButtons();
      if (errorEl) {
        errorEl.textContent = error?.message || "No pudimos abrir el pago seguro. Inténtalo de nuevo.";
        errorEl.hidden = false;
      }
    }
  });
});

window.addEventListener("pageshow", (event) => {
  if (event.persisted) restorePlanButtons();
});

const timerNodes = [...document.querySelectorAll("[data-midnight-timer]")];
if (timerNodes.length) {
  const updateMidnightTimer = () => {
    const now = new Date();
    const end = new Date(now);
    end.setHours(23, 59, 59, 999);
    const diffSec = Math.max(0, Math.floor((end.getTime() - now.getTime()) / 1000));
    const h = String(Math.floor(diffSec / 3600)).padStart(2, "0");
    const m = String(Math.floor((diffSec % 3600) / 60)).padStart(2, "0");
    const s = String(diffSec % 60).padStart(2, "0");
    const formatted = `${h}:${m}:${s}`;
    timerNodes.forEach((el) => { el.textContent = formatted; });
  };
  updateMidnightTimer();
  window.setInterval(updateMidnightTimer, 1000);
}
