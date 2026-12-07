# SpatialVision AI
### Real-Time Video-Based Area Measurement & Spatial Analysis Engine

SpatialVision AI is a computer vision-based measurement application designed to estimate real-world distances, dimensions, and surface areas from visual input. Its Phase 3 architecture uses depth information and camera intrinsics to convert image pixels into metric 3D coordinates, enabling measurement without requiring a physical reference object such as an A4 sheet.



---

## Overview

Measuring real-world surfaces using images or video is challenging because of scale ambiguity, perspective distortion, lighting changes, blur, and partial occlusion.

SpatialVision AI addresses these challenges through a modular pipeline that combines image processing, target segmentation, depth validation, 3D back-projection, and geometric measurement.

The project includes automatic object measurement and manual distance and polygon measurement tools, with visual overlays and selectable measurement units.

## Key Features

- **Depth-based metric scaling:** Uses per-pixel depth and camera intrinsics to estimate real-world scale without a reference sheet.
- **Automatic object measurement:** Detects multiple objects and estimates their dimensions.
- **Manual distance measurement:** Measures the distance between two selected points.
- **Manual polygon measurement:** Calculates the area of a polygon selected by the user.
- **3D geometry processing:** Uses back-projected 3D points for distance and area calculations.
- **Visual measurement overlays:** Displays detected boundaries and measurement results on the interface.
- **Multiple measurement units:** Supports millimetres, centimetres, and inches.
- **Interactive interface:** Includes light and dark themes, automatic selection, and manual outline tools.
- **Input validation:** Checks depth values and input quality before measurement.

## How It Works

The system follows a six-stage processing pipeline:

1. **Input:** Receives image/video frames and an aligned depth map.
2. **Pre-processing:** Performs input quality checks and validates depth values.
3. **Target detection:** Uses image-processing techniques such as edge and contour detection to identify boundaries.
4. **Depth-based scaling:** Back-projects image coordinates into 3D using camera intrinsic parameters.
5. **Geometry and area calculation:** Calculates distances and polygon areas using 3D coordinates.
6. **Overlay and results:** Displays boundaries, dimensions, and calculated measurements in the user interface.

## System Architecture

```text
Camera / Image / Video Input
           |
           v
     Pre-processing
           |
           v
    Target Detection
           |
           v
 Depth Validation & Calibration
           |
           v
  3D Back-projection
           |
           v
 Distance & Area Calculation
           |
           v
  Visual Overlay & Results
```

The architecture is modular, allowing individual processing stages to be tested and improved independently.

## Depth-Based Measurement

For a pixel `(u, v)` with depth `Z`, the system uses camera intrinsics `(fx, fy, cx, cy)` to back-project the pixel into 3D:

```text
X = (u - cx) * Z / fx
Y = (v - cy) * Z / fy
Z = Z
```

The 3D coordinates are then used for geometric calculations.

For a 3D polygon, its area is calculated using the cross-product method:

```text
A = 1/2 * | sum(Pi x Pi+1) |
```

Invalid depth values, including zero, NaN, and out-of-range values, are filtered during validation.

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React 19, Vite, Tailwind CSS 4 |
| Visualisation | Canvas API |
| Backend | Python, FastAPI |
| Computer Vision | OpenCV |
| Numerical Processing | NumPy |
| API Documentation | FastAPI Swagger UI |
| Deployment | Vercel (live demo) |
| Version Control | Git and GitHub |

## Backend API

The backend exposes the following REST API endpoints:

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/calibrate-depth` | Validates depth and camera intrinsics and creates a measurement session |
| POST | `/api/auto-measure` | Detects and measures multiple objects |
| POST | `/api/manual-distance` | Calculates the distance between two points in millimetres |
| POST | `/api/manual-polygon` | Calculates the area of a polygon containing three or more points |

Measurement endpoints use the session created during depth calibration.

Interactive API documentation is available at:

```text
http://localhost:8000/docs
```

## Getting Started

### Prerequisites

- Python 3.10 or a compatible Python version
- Node.js and npm
- Git

### 1. Clone the repository

```bash
git clone https://github.com/Nikki31Chaudhary/-SpatialVision-AI.git
cd -SpatialVision-AI/SpatialVision-AI
```

### 2. Run the backend

```bash
cd backend
python -m venv venv
```

Activate the virtual environment:

**Windows**
```bash
venv\Scripts\activate
```

**macOS / Linux**
```bash
source venv/bin/activate
```

Install dependencies:

```bash
pip install -r requirements.txt
```

Start the FastAPI server:

```bash
uvicorn main:app --reload
```

The backend will usually be available at `http://localhost:8000`.

### 3. Run the frontend

Open a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Open the local URL printed by Vite in your terminal.

> If the frontend requires a backend URL or environment variable, configure it using the variable name expected by the frontend code and point it to your running backend.

## Project Structure

```text
SpatialVision-AI/
├── backend/
│   ├── main.py
│   └── requirements.txt
├── frontend/
│   └── ...
├── render.yaml
├── run.bat
└── .gitignore
```

The frontend folder contains the React application. The backend folder contains the FastAPI application and its Python dependencies.

## Testing and Results

The project evaluation includes unit testing, black-box testing, and white-box testing.

The presentation reports the following **Phase 1 A4-reference baseline** results:

| Metric | Reported Result |
|---|---:|
| Area MAPE | 3.5% |
| Manual polygon area error | ±2.5% |
| Successful calibration | 90% |
| Average processing time | 1.2 seconds |
| Test scenes | 10 |

**Important:** These figures are from the Phase 1 A4-sheet baseline. They should not be interpreted as measured accuracy results for the final depth-based system. Depth-based accuracy figures have not yet been reported.

## Limitations

- The depth-based workflow requires valid depth information and camera intrinsics.
- Measurements are estimates and are not certified surveying values.
- Lens distortion is not currently corrected.
- Results can be affected by input quality, lighting, blur, viewing angle, and occlusion.

## Future Scope

- 3D reconstruction and integration with SLAM / AR.
- Learned segmentation models.
- Evaluation on a larger and more diverse dataset.
- Further improvements to robustness and measurement accuracy.

## Team

**Group No. 88 — GLA University, Mathura**

| Name | Role |
|---|---|
| Nikki Chaudhary | AI/ML and 3D Reconstruction |
| Shristi Upadhyay | Computer Vision and Spatial Analysis |
| Somya Bhadauriya | Application, Testing and Documentation |

**Project Mentor:** Dr. Rohini Raina  
**Department:** Computer Engineering & Applications  
**Project Phase:** Phase 3

---

## Acknowledgement

We sincerely thank our project mentor, **Dr. Rohini Raina**, and **GLA University, Mathura**, for their guidance and support throughout the development of SpatialVision AI.

---

*SpatialVision AI — Turning visual input into spatial measurements.*
