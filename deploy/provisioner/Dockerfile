FROM docker:27-cli

RUN apk add --no-cache bash openssl python3 docker-cli-compose

WORKDIR /app
COPY deploy.sh /app/deploy.sh
COPY compose.yml /app/compose.yml
COPY provisioner/provisioner.py /app/provisioner.py
RUN chmod 0755 /app/deploy.sh

ENTRYPOINT ["python3", "/app/provisioner.py"]
