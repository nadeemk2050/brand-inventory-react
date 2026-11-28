// Sharing a generated PDF to WhatsApp.
//
// A browser cannot attach a file to a WhatsApp chat through a URL, so there are
// two paths:
//   1. Web Share API with files (Android/iOS, installed PWA): the native share
//      sheet opens with the PDF attached - pick WhatsApp and send it directly.
//   2. Everywhere else (desktop): the PDF is downloaded and WhatsApp opens with
//      the caption ready, so the user only has to attach the downloaded file.

export const WHATSAPP_FALLBACK_NOTICE =
    "The PDF was downloaded and WhatsApp is opening. Attach the downloaded PDF there to send it as a document.";

const WHATSAPP_URL = "https://wa.me/";

function buildPdfFile(doc, fileName) {
    if (typeof File === "undefined" || typeof Blob === "undefined") return null;
    try {
        const blob = doc.output("blob");
        return new File([blob], fileName, { type: "application/pdf" });
    } catch (error) {
        console.error("Could not build PDF file for sharing:", error);
        return null;
    }
}

/**
 * Share a jsPDF document to WhatsApp.
 * Resolves to 'shared' | 'cancelled' | 'fallback'.
 */
export async function sharePdfToWhatsApp(doc, fileName, { text = "", title = "" } = {}) {
    const file = buildPdfFile(doc, fileName);
    const canShareFiles = file
        && typeof navigator !== "undefined"
        && typeof navigator.canShare === "function"
        && navigator.canShare({ files: [file] });

    if (canShareFiles) {
        try {
            await navigator.share({ files: [file], title, text });
            return "shared";
        } catch (error) {
            if (error && error.name === "AbortError") return "cancelled";
            // Fall through to the download + WhatsApp Web path
            console.error("Web Share failed, falling back to download:", error);
        }
    }

    doc.save(fileName);
    const url = `${WHATSAPP_URL}?text=${encodeURIComponent(text || fileName)}`;
    window.open(url, "_blank", "noopener,noreferrer");
    return "fallback";
}
