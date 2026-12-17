
document.addEventListener("DOMContentLoaded", function () {
  console.log("KlikPay iniciada!");

  // Animação dos cartões
  const cards = document.querySelectorAll(".product-card");

  cards.forEach(function (card, index) {
    card.style.opacity = "0";

    setTimeout(function () {
      card.style.transition = "opacity 0.6s ease";
      card.style.opacity = "1";
    }, 200 * index);
  });

  // Mensagem de boas-vindas
  console.log("Bem-vindo à KlikPay!");
});
