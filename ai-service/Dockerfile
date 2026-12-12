FROM python:3.12-slim

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 build-essential zlib1g-dev libjpeg-dev libpng-dev && rm -rf /var/lib/apt/lists/*
COPY requirements.txt ./
# CPU build of PyTorch: the default Linux wheels add several GB of CUDA libraries.
RUN pip install --no-cache-dir torch==2.4.0 torchvision==0.19.0 --index-url https://download.pytorch.org/whl/cpu
RUN rm -rf /root/.cache/pip && pip install --no-cache-dir -r requirements.txt
COPY app ./app

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
