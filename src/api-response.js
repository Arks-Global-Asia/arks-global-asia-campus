export async function readApiResponse(response) {
  let data;
  try {
    data = await response.json();
  } catch {
    const message = response.status >= 500
      ? "The campus service is temporarily unavailable. Please try again shortly."
      : "The campus returned an unexpected response. Please try again.";
    throw Object.assign(new Error(message), { status: response.status });
  }
  if (!response.ok) {
    const error = new Error(data?.error || "The request could not be completed. Please try again.");
    error.status = response.status;
    if (response.status === 409 && data?.payment) error.recordedPayment = data;
    throw error;
  }
  return data;
}
