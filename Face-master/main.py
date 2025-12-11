from fastapi import FastAPI, File, UploadFile, HTTPException, Form, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
import numpy as np
import uuid
from database import get_supabase_client
from models import FaceRegisterResponse, FaceRecognitionResponse, Box, AlertEmail
from utils import get_face_encoding_and_box, compare_faces
import io
import os
import requests
from fastapi import Query
import smtplib
from email.message import EmailMessage
from datetime import datetime, timezone

app = FastAPI(title="Face Recognition API", debug=True)


# -----------------------------
# Auto-download ArcFace model
# -----------------------------
BASE_DIR = os.path.dirname(__file__)
MODEL_DIR = os.path.join(BASE_DIR, "models")
MODEL_PATH = os.path.join(MODEL_DIR, "arcface.onnx")


if not os.path.exists(MODEL_PATH):
    os.makedirs(MODEL_DIR, exist_ok=True)
    print("Downloading ArcFace model...")
    url = "https://huggingface.co/FoivosPar/Arc2Face/resolve/da2f1e9aa3954dad093213acfc9ae75a68da6ffd/arcface.onnx"
    r = requests.get(url, stream=True)
    with open(MODEL_PATH, "wb") as f:
        for chunk in r.iter_content(chunk_size=8192):
            if chunk:
                f.write(chunk)
    print(f"ArcFace model downloaded to {MODEL_PATH}")


# CORS for local testing
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


supabase = get_supabase_client()

last_detected_name = None
last_detected_type = None
last_detected_time = None


ALERT_SMTP_USER = os.getenv("SMTP_USER", "frspbpatrolbot@gmail.com")
ALERT_SMTP_PASS = os.getenv("SMTP_PASS", "Iampatrolbot2000")
ALERT_SMTP_HOST = os.getenv("SMTP_HOST", "smtp.gmail.com")
ALERT_SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))


def log_detection(name: str, type_: str, confidence: float):
    try:
        supabase.table("detections").insert({
            "name": name,
            "type": type_,
            "confidence": confidence,
            "event": "detect",
        }).execute()
    except Exception as e:
        print("LOG DETECTION ERROR:", e)


def get_current_alert_email() -> str | None:
    res = supabase.table("settings").select("alert_email").limit(1).execute()
    if not res.data:
        return None
    return res.data[0]["alert_email"]



@app.get("/")
async def root():
    return {"message": "Face Recognition API is running", "status": "healthy"}


@app.post("/register", response_model=FaceRegisterResponse)
async def register_face(
    name: str = Form(...),
    type: str = Form("user"),  # "user" or "wanted"
    image: UploadFile = None     # Make it optional
):
    """Register a new face with 128-dimensional encoding"""
    if image is None:
        raise HTTPException(status_code=400, detail="No image provided. Use webcam or upload a file.")
    
    # normalize to lowercase
    norm_type = type.lower()
    
    try:
        # Read image
        image_bytes = await image.read()
        
        # Get face encoding (128 dimensions)
        face_encoding, _ = get_face_encoding_and_box(image_bytes)

        if face_encoding is None:
            raise HTTPException(status_code=400, detail="No face detected in image")
        
        # Generate unique ID
        face_id = str(uuid.uuid4())
        
        # Upload image to Supabase Storage
        file_path = f"faces/{face_id}.jpg"
        supabase.storage.from_("face-images").upload(
            path=file_path,
            file=image_bytes,
            file_options={"content-type": "image/jpeg"}
        )
        

        # Store face data in database
        data = {
            "id": face_id,
            "name": name,
            "encoding": face_encoding.tolist(),  # Convert numpy array to list
            "image_path": file_path,
            "type": norm_type
        }
        
        supabase.table("faces").insert(data).execute()
        
        return FaceRegisterResponse(
            status="success",
            name=name,
            face_id=face_id,
            type=norm_type
        )
    
    except Exception as e:
        print("REGISTER FACE ERROR:", e)
        raise HTTPException(status_code=500, detail=str(e))





@app.post("/recognize", response_model=FaceRecognitionResponse)
async def recognize_face(image: UploadFile = File(...)):
    """Recognize a face by comparing with stored encodings."""
    try:
        image_bytes = await image.read()


        # Get face encoding + box
        face_encoding, box = get_face_encoding_and_box(image_bytes)


        if face_encoding is None:
            # No face detected
            return FaceRecognitionResponse(
                name="No face detected",
                confidence=0.0,
                match=False,
                box=None,
                type="unknown"
            )


        stored_faces = supabase.table("faces").select("*").execute()


        if not stored_faces.data:
            raise HTTPException(status_code=404, detail="No faces registered yet")


        best_match_name = None
        best_confidence = 0.0
        best_type = "unknown"


        for face in stored_faces.data:
            known_encoding = np.array(face["encoding"], dtype=np.float32)
            match, confidence = compare_faces(
                known_encoding, face_encoding, tolerance=0.07
            )


            if confidence > best_confidence:
                best_confidence = confidence
                best_match_name = face["name"]
                best_type = face["type"].lower()



        is_match = best_confidence >= 0.07
        result_name = best_match_name if best_match_name is not None else "Unknown"


        box_obj = None
        if box is not None:
            x, y, w, h = box
            box_obj = Box(x=x, y=y, w=w, h=h)


        # -----------------------------
        # 2-second rule + wanted email
        # -----------------------------
        global last_detected_name, last_detected_type, last_detected_time
        global last_unknown_time, unknown_active

        now = datetime.now(timezone.utc)
        should_email_wanted = False
        should_email_unknown = False
        # Debug: see what recognition decided
        print("RECOGNIZE RESULT:", result_name, best_type, best_confidence, "MATCH:", is_match)

        if is_match:
            # reset unknown tracking when we have a match
            unknown_active = False
            last_unknown_time = None

            # Same person and type as last call?
            if last_detected_name == result_name and last_detected_type == best_type:
                dt = (now - last_detected_time).total_seconds() if last_detected_time else None
                print("DT BETWEEN MATCHES:", dt)
                # Only if wanted and seen for at least 2 seconds
                if dt is not None and dt >= 2.0 and best_type == "wanted":
                    should_email_wanted = True
            # Update state for next call
            last_detected_name = result_name
            last_detected_type = best_type
            last_detected_time = now
        else:
            # No match but a face was detected -> unknown person
            last_detected_name = None
            last_detected_type = None
            last_detected_time = None

            if not unknown_active:
                # Start tracking unknown
                unknown_active = True
                last_unknown_time = now
                print("UNKNOWN STARTED AT:", last_unknown_time.isoformat())
            else:
                # Already tracking unknown, check duration
                dt_unknown = (now - last_unknown_time).total_seconds() if last_unknown_time else None
                print("DT UNKNOWN:", dt_unknown)
                if dt_unknown is not None and dt_unknown >= 2.0:
                    should_email_unknown = True
                    # reset so we don't spam every call
                    unknown_active = False
                    last_unknown_time = None



        if should_email_unknown:
            detect_id = str(uuid.uuid4())
            detect_path = f"detections/{detect_id}.jpg"

            try:
                supabase.storage.from_("face-images").upload(
                    path=detect_path,
                    file=image_bytes,
                    file_options={"content-type": "image/jpeg"}
                )
                image_url = supabase.storage.from_("face-images").get_public_url(detect_path)
                print("UNKNOWN SNAPSHOT STORED AT:", detect_path, "URL:", image_url)
            except Exception as e:
                print("UNKNOWN SNAPSHOT UPLOAD ERROR:", e)
                image_url = ""

            print("SENDING UNKNOWN ALERT")
            try:
                send_unknown_email_alert(image_url, now)
            except Exception as e:
                print("UNKNOWN EMAIL ERROR (outer):", e)


        log_detection(result_name, best_type if is_match else "unknown", best_confidence)

        return FaceRecognitionResponse(
            name=result_name,
            confidence=best_confidence,
            match=is_match,
            box=box_obj,
            type=best_type
        )



    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))



@app.put("/faces/{face_id}")
async def update_face(face_id: str, name: str = Form(...), type: str = Form(...)):
    norm_type = type.lower()
    supabase.table("faces").update({"name": name, "type": norm_type}).eq("id", face_id).execute()
    return {"status": "success"}


from fastapi import Query

@app.get("/faces")
async def get_faces(name: str = Query(None)):
    """Get all registered faces, optionally filtered by name"""
    try:
        # Start building query
        query = supabase.table("faces").select("id, name, image_path, type")
        
        # Filter by name if provided
        if name:
            query = query.eq("name", name)
        
        # Execute the query
        result = query.execute()
        
        # Ensure we only return data
        faces = result.data if result.data else []
        return {"faces": faces}
    
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.delete("/faces/{face_id}")
async def delete_face(face_id: str):
    """Delete a registered face"""
    try:
        # Get face data
        face = supabase.table("faces").select("image_path").eq("id", face_id).execute()
        
        if not face.data:
            raise HTTPException(status_code=404, detail="Face not found")
        
        # Delete from storage
        supabase.storage.from_("face-images").remove([face.data[0]["image_path"]])
        
        # Delete from database
        supabase.table("faces").delete().eq("id", face_id).execute()
        
        return {"status": "success", "message": "Face deleted"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/alert-email", response_model=AlertEmail)
async def get_alert_email():
    # assume only one row in settings
    res = supabase.table("settings").select("alert_email").limit(1).execute()
    if not res.data:
        raise HTTPException(status_code=404, detail="No email configured")
    return AlertEmail(email=res.data[0]["alert_email"])


def send_wanted_email_alert(name: str, confidence: float, image_url: str, ts: datetime):
    alert_email = get_current_alert_email()
    if not (alert_email and ALERT_SMTP_USER and ALERT_SMTP_PASS and ALERT_SMTP_HOST):
        print("Email not configured; skipping wanted alert")
        return

    msg = EmailMessage()
    msg["Subject"] = f"[ALERT] Wanted person detected: {name}"
    msg["From"] = ALERT_SMTP_USER           # sender (bot Gmail)
    msg["To"] = alert_email                 # recipient from DB

    body = (
        f"Wanted person detected.\n\n"
        f"Name: {name}\n"
        f"Confidence: {confidence:.2%}\n"
        f"Time: {ts.isoformat()}\n"
        f"Image: {image_url}\n"
    )
    msg.set_content(body)

    with smtplib.SMTP(ALERT_SMTP_HOST, ALERT_SMTP_PORT) as server:
        server.starttls()
        server.login(ALERT_SMTP_USER, ALERT_SMTP_PASS)
        server.send_message(msg)

def send_unknown_email_alert(image_url: str, ts: datetime):
    alert_email = get_current_alert_email()
    if not (alert_email and ALERT_SMTP_USER and ALERT_SMTP_PASS and ALERT_SMTP_HOST):
        print("Email not configured; skipping unknown alert")
        return

    msg = EmailMessage()
    msg["Subject"] = "[ALERT] Unknown person detected"
    msg["From"] = ALERT_SMTP_USER
    msg["To"] = alert_email

    body = (
        "Unknown person detected.\n\n"
        f"Time: {ts.isoformat()}\n"
        f"Image: {image_url}\n"
    )
    msg.set_content(body)

    try:
        with smtplib.SMTP(ALERT_SMTP_HOST, ALERT_SMTP_PORT) as server:
            server.starttls()
            server.login(ALERT_SMTP_USER, ALERT_SMTP_PASS)
            server.send_message(msg)
        print("UNKNOWN EMAIL SENT OK")
    except Exception as e:
        print("UNKNOWN EMAIL ERROR (SMTP):", e)

@app.get("/detections")
async def get_detections(limit: int = 20, offset: int = 0, type: str | None = None):
    try:
        # Calculate the range for pagination
        start = offset
        end = offset + limit - 1
        
        # Build the query
        query = (
            supabase
            .table("detections")
            .select("id, name, type, confidence, event, created_at", count="exact")
            .order("created_at", desc=True)
            .range(start, end)
        )
        
        if type:
            query = query.eq("type", type)
        
        res = query.execute()
        
        # Get total count
        total_count = res.count if res.count is not None else 0
        has_more = (offset + len(res.data)) < total_count
        
        return {
            "detections": res.data,
            "total": total_count,
            "has_more": has_more
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
