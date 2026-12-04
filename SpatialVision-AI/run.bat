@echo off
cd /d "%~dp0"
start "SpatialVision backend" cmd /k "cd backend && python -m pip install -r requirements.txt && python -m uvicorn main:app --port 8000"
start "SpatialVision frontend" cmd /k "cd frontend && npm install && npm run dev"
timeout /t 10 >nul
start http://localhost:5173
