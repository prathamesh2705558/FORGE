
from fastapi import FastAPI

app = FastAPI(title="IMG Forge AI Service")

@app.get("/health")
def health():
    return {
        "service": "AI/MCP Service",
        "status": "running"
    }
