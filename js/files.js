// ==========================================================
// Boncoeur Family — Files: choosing, shrinking, uploading, viewing
//
// Files live in private buckets. They are shown through signed URLs
// that expire after 10 minutes, and the database decides who may get
// one (see can_read_file in the media migration).
// ==========================================================

const MEDIA_BUCKET = "family-media";
const DOCUMENT_BUCKET = "family-documents";
const MAX_MEDIA_MB = 50;
const MAX_DOCUMENT_MB = 20;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime"];
const DOCUMENT_TYPES = {
  "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "text/plain": "txt",
  "application/msword": "doc", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

function formatSize(bytes) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Click, tap or drag files onto it. On phones the picker offers the
// camera and the photo library.
function dropzoneHtml(accept, text, multiple = true) {
  return `<label class="dropzone" tabindex="-1"><i data-lucide="upload"></i><strong>${escapeHtml(text)}</strong><small>Tap to choose, or drag files here</small>
    <input type="file" accept="${accept.join(",")}"${multiple ? " multiple" : ""} class="sr-only" /></label>`;
}

function wireDropzone(zone, onFiles) {
  const input = zone.querySelector("input");
  input.addEventListener("change", () => {
    onFiles([...input.files]);
    input.value = ""; // so the same file can be chosen again
  });
  ["dragenter", "dragover"].forEach((name) => zone.addEventListener(name, (e) => { e.preventDefault(); zone.classList.add("is-over"); }));
  ["dragleave", "drop"].forEach((name) => zone.addEventListener(name, (e) => { e.preventDefault(); zone.classList.remove("is-over"); }));
  zone.addEventListener("drop", (e) => onFiles([...e.dataTransfer.files]));
}

function canvasToJpeg(source, width, height, maxSide, quality) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff"; // see-through PNGs would turn black
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("This photo could not be read."))), "image/jpeg", quality));
}

// Shrinks a photo for storage. Redrawing it also drops hidden data such
// as the GPS position a phone saves inside every picture.
async function prepareImage(file, sides = [2000, 480]) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This photo format can't be read here. Please use JPG, PNG or WebP.");
  }
  const blobs = [];
  for (const side of sides) blobs.push(await canvasToJpeg(bitmap, bitmap.width, bitmap.height, side, 0.85));
  bitmap.close();
  return blobs;
}

// A still picture for a video. Returns null if the browser can't play it.
function videoPoster(file) {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    const done = (result) => { clearTimeout(timer); URL.revokeObjectURL(url); resolve(result); };
    const timer = setTimeout(() => done(null), 8000);
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.onerror = () => done(null);
    video.onloadeddata = () => { video.currentTime = Math.min(0.5, (video.duration || 1) / 2); };
    video.onseeked = () => canvasToJpeg(video, video.videoWidth, video.videoHeight, 480, 0.8).then(done, () => done(null));
    video.src = url;
  });
}

// XMLHttpRequest because it can report upload progress; the Supabase
// client cannot.
async function uploadFile(bucket, path, blob, onProgress = () => {}) {
  const { data } = await supabaseClient.auth.getSession();
  await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${APP_CONFIG.url}/storage/v1/object/${bucket}/${path}`);
    xhr.setRequestHeader("Authorization", `Bearer ${data.session?.access_token}`);
    xhr.setRequestHeader("apikey", APP_CONFIG.key);
    xhr.setRequestHeader("Content-Type", blob.type);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onerror = () => reject(new Error("Failed to fetch"));
    xhr.onload = () => {
      if (xhr.status < 300) return resolve();
      let message = "";
      try { message = JSON.parse(xhr.responseText).message; } catch { /* not JSON */ }
      reject(new Error(message || "The upload failed. Please try again."));
    };
    xhr.send(blob);
  });
  return path;
}

async function removeFiles(bucket, paths) {
  const list = paths.filter(Boolean);
  if (list.length) await run(supabaseClient.storage.from(bucket).remove(list));
}

// path -> temporary address, for the files this person may see.
async function signedUrls(bucket, paths) {
  const list = [...new Set(paths.filter(Boolean))];
  if (!list.length) return {};
  const data = await run(supabaseClient.storage.from(bucket).createSignedUrls(list, 600));
  return Object.fromEntries(data.filter((d) => d.signedUrl).map((d) => [d.path, d.signedUrl]));
}

function newFilePath(familyId, folder, extension) {
  return `${familyId}/${folder}/${crypto.randomUUID()}.${extension}`;
}
