const API_URL = 'http://localhost:8000';     // your FastAPI backend
const FRAME_SERVER_URL = 'http://192.168.254.101:8001'; // your frame-server (change to Railway later)
const SUPABASE_PUBLIC_URL = "https://kvavhykbqpndnaajbdqv.supabase.co/storage/v1/object/public/face-images";

const alertEmailForm = document.getElementById('alertEmailForm');
const alertEmailInput = document.getElementById('alertEmailInput');
const alertEmailResult = document.getElementById('alertEmailResult');
const logsContent = document.getElementById('logsContent');


function showTab(tabName) {
    // Hide all tabs
    document.querySelectorAll('.tab-content').forEach(tab => {
        tab.classList.remove('active');
    });
    
    // Remove active from all nav buttons
    document.querySelectorAll('.nav-btn').forEach(btn => {
        btn.classList.remove('active');
        btn.blur();
    });
    
    // Show selected tab
    document.getElementById(tabName).classList.add('active');
    
    // Set active nav button
    event.target.classList.add('active');

    // Load data for specific tabs
    if (tabName === 'gallery') {
        loadGallery();
    } else if (tabName === 'logs') {
        loadLogs('all', true); // Changed to pass true for reset
    }
}


async function loadAlertEmail() {
    if (!alertEmailInput) return;
    try {
        const resp = await fetch(`${API_URL}/alert-email`);
        if (!resp.ok) return;
        const data = await resp.json();
        alertEmailInput.value = data.email || '';
    } catch (e) {
        console.error('Failed to load alert email', e);
    }
}

document.addEventListener('DOMContentLoaded', () => {
    loadAlertEmail();
});


if (alertEmailForm) {
    alertEmailForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = alertEmailInput.value;
        try {
            const resp = await fetch(`${API_URL}/alert-email`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email })
            });
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.detail || 'Failed to save alert email');
            alertEmailResult.innerHTML = '<div class="success">Alert email saved.</div>';
        } catch (err) {
            alertEmailResult.innerHTML = `<div class="error">${err.message}</div>`;
        }
    });
}


// Register Tab Logic
const registerVideo = document.getElementById('registerVideo');
const startRegisterWebcamBtn = document.getElementById('startRegisterWebcam');
const registerResult = document.getElementById('registerResult');
let registerStream = null;

startRegisterWebcamBtn.addEventListener('click', async () => {
    try {
        if (registerStream) {
            registerStream.getTracks().forEach(t => t.stop());
            registerStream = null;
            startRegisterWebcamBtn.textContent = 'Start Webcam';
            registerVideo.srcObject = null;
            return;
        }

        registerStream = await navigator.mediaDevices.getUserMedia({ video: true });
        registerVideo.srcObject = registerStream;
        startRegisterWebcamBtn.textContent = 'Stop Webcam';
    } catch (err) {
        registerResult.innerHTML = `<div class="error">❌ Webcam error: ${err.message}</div>`;
    }
});

document.getElementById('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = document.getElementById('name').value;
    const type = document.getElementById('type').value;
    const fileInput = document.getElementById('fileUpload');

    let imageBlob = null;

    // Case 1: webcam is active
    if (registerStream) {
        const canvas = document.createElement('canvas');
        canvas.width = registerVideo.videoWidth;
        canvas.height = registerVideo.videoHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(registerVideo, 0, 0, canvas.width, canvas.height);

        imageBlob = await new Promise(r => canvas.toBlob(r, 'image/jpeg'));
    } 
    // Case 2: file uploaded
    else if (fileInput.files.length > 0) {
        imageBlob = fileInput.files[0];
    } 
    // Neither webcam nor file
    else {
        registerResult.innerHTML = `<div class="error">❌ Please start the webcam or upload an image.</div>`;
        return;
    }

    const file = new File([imageBlob], 'register.jpg', { type: 'image/jpeg' });

    const formData = new FormData();
    formData.append('name', name);
    formData.append('type', type);
    formData.append('image', file);

    try {
        const response = await fetch(`${API_URL}/register`, {
            method: 'POST',
            body: formData
        });
        const data = await response.json();
        if (response.ok) {
            registerResult.innerHTML = `<div class="success">✅ Successfully registered ${data.name}!</div>`;
            document.getElementById('registerForm').reset();
            // Stop webcam after registration
            if (registerStream) {
                registerStream.getTracks().forEach(t => t.stop());
                registerStream = null;
                registerVideo.srcObject = null;
                startRegisterWebcamBtn.textContent = 'Start Webcam';
            }
        } else {
            throw new Error(data.detail);
        }
    } catch (error) {
        registerResult.innerHTML = `<div class="error">❌ Error: ${error.message}</div>`;
    }
});

// ESP32 Recognition Logic
const esp32Canvas = document.getElementById('esp32Canvas');
const esp32Ctx = esp32Canvas.getContext('2d');
const recognizeResult = document.getElementById('recognizeResult');

const FRAME_WS_URL = 'ws://192.168.254.101:8001/ws';
const STATUS_URL = `${FRAME_SERVER_URL}/status`;

let lastFrameImage = null;
let hasFace = false;

const esp32Ws = new WebSocket(FRAME_WS_URL);
esp32Ws.binaryType = 'blob';

esp32Ws.onopen = () => {
    esp32Ws.send('browser');
};

esp32Ws.onmessage = (ev) => {
    const blob = ev.data;
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
        lastFrameImage = img;
        esp32Canvas.width = img.width;
        esp32Canvas.height = img.height;
        esp32Ctx.drawImage(img, 0, 0);
        if (hasFace) drawBox(hasFace);
        URL.revokeObjectURL(url);
    };
    img.src = url;
};

setInterval(async () => {
    try {
        const resp = await fetch(STATUS_URL, { cache: 'no-store' });
        if (!resp.ok) return;
        const data = await resp.json();
        if (!data.result) return;

        const r = data.result;
        const confidencePercent = (r.confidence * 100).toFixed(2);
        const resultClass = r.match ? (r.type === 'wanted' ? 'warning' : 'success') : 'warning';

        recognizeResult.innerHTML = `
            <div class="${resultClass}">
                <h3>${r.match ? (r.type === 'wanted' ? '⚠️ Wanted!' : '✅ Match Found!') : '⚠️ No Match'}</h3>
                <p><strong>Name:</strong> ${r.name}</p>
                <p><strong>Type:</strong> ${r.type}</p>
                <p><strong>Confidence:</strong> ${confidencePercent}%</p>
            </div>
        `;

        if (r.box && lastFrameImage) {
            hasFace = r;
            drawBox(r);
        } else {
            hasFace = false;
            if (lastFrameImage) esp32Ctx.drawImage(lastFrameImage, 0, 0);
        }
    } catch (e) { console.error('status error', e); }
}, 500);

function drawBox(r) {
    if (!lastFrameImage) return;
    esp32Ctx.drawImage(lastFrameImage, 0, 0);
    const { x, y, w, h } = r.box;
    const confidencePercent = (r.confidence * 100).toFixed(2);
    const label = `${r.name} (${confidencePercent}%)`;
    esp32Ctx.strokeStyle = '#00e5ff';
    esp32Ctx.lineWidth = 2;
    esp32Ctx.strokeRect(x, y, w, h);
    esp32Ctx.font = '14px "Courier New", monospace';
    esp32Ctx.fillStyle = 'rgba(0,0,0,0.7)';
    const padding = 4;
    const textWidth = esp32Ctx.measureText(label).width;
    const textX = x;
    const textY = Math.max(y - 4, 16);
    esp32Ctx.fillRect(textX - padding, textY - 14, textWidth + padding * 2, 18);
    esp32Ctx.strokeRect(textX - padding, textY - 14, textWidth + padding * 2, 18);
    esp32Ctx.fillStyle = '#00e5ff';
    esp32Ctx.fillText(label, textX, textY);
}

// -------------------- Gallery Tab Logic --------------------
async function loadGallery() {
    try {
        const response = await fetch(`${API_URL}/faces`);
        const data = await response.json();
        const galleryDiv = document.getElementById('galleryContent');

        if (!data.faces || data.faces.length === 0) {
            galleryDiv.innerHTML = '<p>No faces registered yet.</p>';
            return;
        }

        // Group by type, then by name
        const grouped = {};
        data.faces.forEach(face => {
            const typeKey = face.type;   // no forced "wanted" grouping
            const nameKey = face.name;   // no "All Wanted"

            if (!grouped[typeKey]) grouped[typeKey] = {};
            if (!grouped[typeKey][nameKey]) grouped[typeKey][nameKey] = [];
            grouped[typeKey][nameKey].push(face);
        });

        // Render folders
        galleryDiv.innerHTML = Object.keys(grouped).map(type => `
            <div class="folder">
                <h2>${type.charAt(0).toUpperCase() + type.slice(1)}</h2>
                ${Object.keys(grouped[type]).map(name => `
                    <div class="person-folder">
                        <h3>${name}</h3>
                        <p>Photos: ${grouped[type][name].length}</p>
                        <button onclick="editFace('${grouped[type][name][0].id}', '${name}', '${type}')">Edit</button>
                        <button onclick="deleteFace('${grouped[type][name][0].id}')">Delete</button>
                        <button onclick="viewFace('${grouped[type][name][0].name}')">View Image</button>
                    </div>
                `).join('')}
            </div>
        `).join('');
    } catch (error) {
        console.error('Error loading gallery:', error);
    }
}


// -------------------- Edit Face --------------------
async function editFace(faceId, currentName, currentType) {
    // Create popup
    const popup = document.createElement('div');
    popup.className = 'popup';
    popup.innerHTML = `
        <div class="popup-content">
            <h3>Edit Face</h3>
            <label>Name:</label>
            <input type="text" id="editName" value="${currentName}">
            <label>Type:</label>
            <select id="editType">
                <option value="User" ${currentType === 'User' ? 'selected' : ''}>User</option>
                <option value="Wanted" ${currentType === 'Wanted' ? 'selected' : ''}>Wanted</option>
            </select>
            <div class="popup-buttons">
                <button id="cancelBtn">Cancel</button>
                <button id="saveBtn">Save</button>
            </div>
        </div>
    `;
    document.body.appendChild(popup);

    document.getElementById('cancelBtn').onclick = () => popup.remove();

    document.getElementById('saveBtn').onclick = async () => {
        const newName = document.getElementById('editName').value;
        const newType = document.getElementById('editType').value;
        if (!newName || !newType) return alert('Name and Type cannot be empty.');

        try {
            const formData = new FormData();
            formData.append('name', newName);
            formData.append('type', newType);

            const response = await fetch(`${API_URL}/faces/${faceId}`, {
                method: 'PUT',
                body: formData
            });

            if (response.ok) {
                alert('Face updated!');
                popup.remove();
                loadGallery();
            } else {
                alert('Error updating face');
            }
        } catch (error) {
            alert('Error: ' + error.message);
        }
    };
}

// -------------------- Delete Face --------------------
async function deleteFace(faceId) {
    if (!confirm('Are you sure you want to delete this face?')) return;
    try {
        const response = await fetch(`${API_URL}/faces/${faceId}`, { method: 'DELETE' });
        if (response.ok) {
            alert('Face deleted successfully!');
            loadGallery();
        } else { throw new Error('Failed to delete face'); }
    } catch (error) { alert('Error: ' + error.message); }
}

// -------------------- View Face Image --------------------
// -------------------- View Face Image --------------------
async function viewFace(personName) {
    try {
        // Fetch all images for this person from the backend
        const res = await fetch(`${API_URL}/faces?name=${encodeURIComponent(personName)}`);
        const data = await res.json();

        if (!data.faces || data.faces.length === 0) {
            return alert("No images found for this person.");
        }

        // Only images for this person
        const imagePaths = data.faces
            .filter(f => f.name === personName)  // filter strictly by name
            .map(f => `${SUPABASE_PUBLIC_URL}/${f.image_path}`);

        let currentIndex = 0;

        const popup = document.createElement('div');
        popup.className = 'popup';
        popup.innerHTML = `
            <div class="popup-content">
                <h3>${personName}</h3>
                <img id="popupImage" src="${imagePaths[currentIndex]}" style="max-width: 400px; max-height: 300px;" />
                <div class="popup-buttons">
                    <button id="prevBtn">Previous</button>
                    <button id="nextBtn">Next</button>
                    <button id="closeBtn">Close</button>
                </div>
            </div>
        `;
        document.body.appendChild(popup);

        const imgEl = popup.querySelector('#popupImage');
        const prevBtn = popup.querySelector('#prevBtn');
        const nextBtn = popup.querySelector('#nextBtn');
        const closeBtn = popup.querySelector('#closeBtn');

        function updateImage() {
            imgEl.src = imagePaths[currentIndex];
        }

        prevBtn.onclick = () => {
            if (imagePaths.length <= 1) return; // do nothing if only 1 image
            currentIndex = (currentIndex - 1 + imagePaths.length) % imagePaths.length;
            updateImage();
        };

        nextBtn.onclick = () => {
            if (imagePaths.length <= 1) return; // do nothing if only 1 image
            currentIndex = (currentIndex + 1) % imagePaths.length;
            updateImage();
        };

        closeBtn.onclick = () => popup.remove();

    } catch (error) {
        console.error('Error viewing face:', error);
        alert('Error fetching images for this person.');
    }
}

// Global variables for pagination
let currentLogsOffset = 0;
let currentLogsFilter = 'all';
let hasMoreLogs = true;

async function loadLogs(filter, reset = false) {
    const logsContent = document.getElementById('logsContent');
    const loadMoreContainer = document.getElementById('loadMoreContainer');
    
    if (!logsContent) return;
    
    // Reset pagination if new filter or reset requested
    if (reset) {
        currentLogsOffset = 0;
        currentLogsFilter = filter;
        logsContent.innerHTML = '<p style="text-align: center; padding: 20px; color: #8b949e;">Loading...</p>';
    }

    try {
        let url = `${API_URL}/detections?limit=20&offset=${currentLogsOffset}`;
        if (filter === 'wanted') {
            url += '&type=wanted';
        } else if (filter === 'unknown') {
            url += '&type=unknown';
        }

        console.log("FETCHING:", url);
        const resp = await fetch(url);
        const data = await resp.json();
        console.log("RESPONSE:", data);

        if (!resp.ok) {
            throw new Error(data.detail || 'Failed to load logs');
        }

        const detections = data.detections || [];
        hasMoreLogs = data.has_more || false; // Use backend's has_more flag
        
        console.log("Has more logs:", hasMoreLogs, "Total:", data.total);
        
        if (detections.length === 0 && currentLogsOffset === 0) {
            logsContent.innerHTML = '<p style="text-align: center; padding: 20px; color: #8b949e;">No logs yet.</p>';
            if (loadMoreContainer) loadMoreContainer.style.display = 'none';
            return;
        }

        if (detections.length === 0 && currentLogsOffset > 0) {
            hasMoreLogs = false;
            if (loadMoreContainer) {
                document.getElementById('loadMoreBtn').disabled = true;
                document.getElementById('loadMoreBtn').textContent = 'No More Logs';
            }
            return;
        }

        const logsHTML = detections.map(d => {
            const ts = new Date(d.created_at).toLocaleString();
            const conf = (d.confidence * 100).toFixed(2);
            const typeLabel = d.type.charAt(0).toUpperCase() + d.type.slice(1);
            
            let borderColor = '#30363d';
            if (d.type === 'wanted') borderColor = '#da3633';
            else if (d.type === 'unknown') borderColor = '#d29922';
            else borderColor = '#3fb950';
            
            return `
                <div class="log-item" style="border-left-color: ${borderColor};">
                    <span><strong>Time:</strong> ${ts}</span>
                    <span><strong>Name:</strong> ${d.name}</span>
                    <span><strong>Type:</strong> ${typeLabel}</span>
                    <span><strong>Confidence:</strong> ${conf}%</span>
                </div>
            `;
        }).join('');

        if (reset) {
            logsContent.innerHTML = logsHTML;
        } else {
            logsContent.innerHTML += logsHTML;
        }

        // Show/hide load more button
        if (loadMoreContainer) {
            if (hasMoreLogs) {
                loadMoreContainer.style.display = 'block';
                document.getElementById('loadMoreBtn').disabled = false;
                document.getElementById('loadMoreBtn').textContent = 'Load More Logs';
            } else {
                loadMoreContainer.style.display = 'block';
                document.getElementById('loadMoreBtn').disabled = true;
                document.getElementById('loadMoreBtn').textContent = 'No More Logs';
            }
        }

        // Update offset for next load
        currentLogsOffset += detections.length;

    } catch (err) {
        console.error('Error loading logs:', err);
        if (reset) {
            logsContent.innerHTML = `<p style="text-align: center; padding: 20px; color: #f85149;">Error: ${err.message}</p>`;
        }
        if (loadMoreContainer) loadMoreContainer.style.display = 'none';
    }
}

function loadMoreLogs() {
    loadLogs(currentLogsFilter, false);
}


window.loadGallery = loadGallery;

// Webcam Recognition Tab Logic
const webcamVideo = document.getElementById('webcamVideo');
const startWebcamBtn = document.getElementById('startWebcam');
const webcamCanvas = document.getElementById('webcamCanvas');
const webcamCtx = webcamCanvas.getContext('2d');
const webcamResult = document.getElementById('webcamResult');
let webcamStream = null;
let webcamInterval = null;

startWebcamBtn.addEventListener('click', async () => {
    if (webcamStream) {
        webcamStream.getTracks().forEach(track => track.stop());
        webcamStream = null;
        startWebcamBtn.textContent = 'Start Webcam';
        webcamResult.innerHTML = '';
        webcamCtx.clearRect(0, 0, webcamCanvas.width, webcamCanvas.height);
        if (webcamInterval) clearInterval(webcamInterval);
        return;
    }

    try {
        webcamStream = await navigator.mediaDevices.getUserMedia({ video: true });
        webcamVideo.srcObject = webcamStream;
        startWebcamBtn.textContent = 'Stop Webcam';
        webcamResult.innerHTML = 'Webcam started. Recognition every 2 seconds...';

        webcamInterval = setInterval(async () => {
            webcamCanvas.width = webcamVideo.videoWidth;
            webcamCanvas.height = webcamVideo.videoHeight;

            const canvasCapture = document.createElement('canvas');
            canvasCapture.width = webcamVideo.videoWidth;
            canvasCapture.height = webcamVideo.videoHeight;
            const ctxCapture = canvasCapture.getContext('2d');
            ctxCapture.drawImage(webcamVideo, 0, 0, canvasCapture.width, canvasCapture.height);

            const blob = await new Promise(r => canvasCapture.toBlob(r, 'image/jpeg'));
            const file = new File([blob], 'webcam.jpg', { type: 'image/jpeg' });

            const formData = new FormData();
            formData.append('image', file);

            try {
                const response = await fetch(`${API_URL}/recognize`, { method: 'POST', body: formData });
                const data = await response.json();
                if (!response.ok) throw new Error(data.detail);

                const confidencePercent = (data.confidence * 100).toFixed(2);
                const resultClass = data.match ? (data.type === 'wanted' ? 'warning' : 'success') : 'warning';
                webcamResult.innerHTML = `
                    <div class="${resultClass}">
                        <h3>${data.match ? (data.type === 'wanted' ? '⚠️ Wanted!' : '✅ Match Found!') : '⚠️ No Match'}</h3>
                        <p><strong>Name:</strong> ${data.name}</p>
                        <p><strong>Type:</strong> ${data.type}</p>
                        <p><strong>Confidence:</strong> ${confidencePercent}%</p>
                    </div>
                `;

                webcamCtx.clearRect(0, 0, webcamCanvas.width, webcamCanvas.height);
                if (data.box) {
                    const { x, y, w, h } = data.box;
                    const label = `${data.name} (${confidencePercent}%)`;

                    webcamCtx.strokeStyle = '#00e5ff';
                    webcamCtx.lineWidth = 2;
                    webcamCtx.strokeRect(x, y, w, h);

                    webcamCtx.font = '14px "Courier New", monospace';
                    webcamCtx.fillStyle = 'rgba(0,0,0,0.7)';
                    const padding = 4;
                    const textWidth = webcamCtx.measureText(label).width;
                    const textX = x;
                    const textY = Math.max(y - 4, 16);
                    webcamCtx.fillRect(textX - padding, textY - 14, textWidth + padding * 2, 18);
                    webcamCtx.strokeRect(textX - padding, textY - 14, textWidth + padding * 2, 18);
                    webcamCtx.fillStyle = '#00e5ff';
                    webcamCtx.fillText(label, textX, textY);
                }
            } catch (err) {
                webcamResult.innerHTML = `<div class="error">❌ Error: ${err.message}</div>`;
            }
        }, 2000);
    } catch (error) {
        webcamResult.innerHTML = `<div class="error">❌ Webcam access denied or error: ${error.message}</div>`;
    }
});
