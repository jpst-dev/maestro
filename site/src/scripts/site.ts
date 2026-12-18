// Sem JS todas as figuras e seus links para as capturas originais ficam disponíveis.
const buttons = [...document.querySelectorAll<HTMLButtonElement>("[data-view]")];
const pictures = [...document.querySelectorAll<HTMLElement>("[data-picture]")];

function selectView(index: number) {
  buttons.forEach((button, i) => button.setAttribute("aria-pressed", String(i === index)));
  pictures.forEach((picture, i) => { picture.hidden = i !== index; });
}

buttons.forEach((button, index) => {
  button.addEventListener("click", () => selectView(index));
  button.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const next = (index + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) % buttons.length;
    buttons[next].focus();
    selectView(next);
  });
});
selectView(0);
document.querySelector<HTMLElement>(".view-picker")!.hidden = false;

const viewer = document.querySelector<HTMLDialogElement>("#viewer")!;
const image = viewer.querySelector("img")!;
const viewport = viewer.querySelector<HTMLElement>(".image-scroll")!;
const scale = viewer.querySelector<HTMLButtonElement>("[data-scale]")!;
function setScale(detail: boolean) {
  viewer.toggleAttribute("data-detail", detail);
  scale.textContent = detail ? "Ajustar à tela" : "Ampliar detalhes";
  viewport.scrollTo((viewport.scrollWidth - viewport.clientWidth) / 2, 0);
}
scale.addEventListener("click", () => setScale(!viewer.hasAttribute("data-detail")));

for (const link of document.querySelectorAll<HTMLAnchorElement>(".picture")) {
  link.addEventListener("click", event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || !viewer.showModal) return;
    event.preventDefault();
    image.alt = link.querySelector("img")!.alt;
    image.src = link.href;
    viewer.showModal();
    setScale(true);
  });
}
viewer.addEventListener("click", event => {
  if (event.target === viewer) viewer.close();
});

// Exemplo local. O texto exibido não é enviado ao Git nem ao Claude.
const choices = document.querySelector<HTMLElement>("[data-options]")!;
const reset = document.querySelector<HTMLButtonElement>("[data-reset]")!;
const status = document.querySelector<HTMLElement>("[data-status]")!;
const result = document.querySelector<HTMLElement>("[data-result]")!;
const accept = choices.querySelector<HTMLButtonElement>(".accept")!;

function decide(approved: boolean) {
  status.textContent = approved ? "Permissão concedida" : "Pedido recusado";
  result.textContent = approved
    ? "Você autorizou apenas este comando. No app, aguarde o resultado para confirmar o commit."
    : "Você recusou o pedido. O comando não será executado e você pode orientar o Claude no Chat.";
  choices.hidden = true;
  reset.hidden = false;
  reset.focus({ preventScroll: true });
}

accept.addEventListener("click", () => decide(true));
choices.querySelector(".decline")!.addEventListener("click", () => decide(false));
reset.addEventListener("click", () => {
  status.textContent = "Aguardando aprovação";
  result.textContent = "";
  reset.hidden = true;
  choices.hidden = false;
  accept.focus({ preventScroll: true });
});
choices.hidden = false;
