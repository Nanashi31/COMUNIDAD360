const form = document.querySelector("#login-form");
const errorMessage = document.querySelector("#form-error");
const submitButton = document.querySelector("#submit-button");

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  errorMessage.textContent = "";
  if (!form.reportValidity()) return;

  submitButton.disabled = true;
  submitButton.textContent = "Verificando…";
  const data = new FormData(form);
  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: data.get("username"),
        password: String(data.get("password") ?? "").trim(),
      }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "No fue posible iniciar sesión.");
    window.location.assign("/dashboard");
  } catch (error) {
    errorMessage.textContent = error.message || "No fue posible iniciar sesión.";
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = "Iniciar sesión";
  }
});
