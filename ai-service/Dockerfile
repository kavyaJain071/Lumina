FROM python:3.11-slim

WORKDIR /app
# Python 3.11 has ready-made wheels for every dependency, so no compiler is needed.
RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0 && rm -rf /var/lib/apt/lists/*
COPY requirements.txt ./
# CPU build of PyTorch: the default Linux wheels add several GB of CUDA libraries.
RUN pip install --no-cache-dir torch==2.4.0 torchvision==0.19.0 --index-url https://download.pytorch.org/whl/cpu
# A dependency may pull the desktop build of OpenCV, which needs system graphics libraries.
RUN pip install --no-cache-dir -r requirements.txt \
    && pip uninstall -y opencv-python \
    && pip install --no-cache-dir --force-reinstall --no-deps opencv-python-headless==4.10.0.84
COPY app ./app

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
