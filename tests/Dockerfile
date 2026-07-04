FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    libnss3 libatk-bridge2.0-0 libx11-xcb1 libxcomposite1 \
    libxdamage1 libxrandr2 libgbm1 libpango-1.0-0 libcairo2 \
    libasound2 fonts-liberation openssl \
    && rm -rf /var/lib/apt/lists/*

COPY tests/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt && \
    playwright install --with-deps chromium

WORKDIR /app
COPY . .

# Cert generation moved to CMD so it runs after the volume mount
CMD ["sh", "-c", "test -f cert.pem || openssl req -x509 -newkey rsa:2048 -keyout key.pem -out cert.pem -days 365 -nodes -subj '/CN=localhost' && python serve.py & sleep 2 && pytest tests/ -v --tb=short"]
