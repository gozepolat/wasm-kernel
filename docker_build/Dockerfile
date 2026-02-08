# syntax=docker/dockerfile:1.7

FROM node:22-alpine AS build
WORKDIR /workspace

COPY package.json ./
COPY src ./src
COPY config ./config
COPY tests ./tests
COPY tools ./tools

RUN npm run build

FROM build AS test
RUN npm test

FROM python:3.12-alpine AS runtime
WORKDIR /srv/web
COPY --from=build /workspace/dist ./dist
COPY docker_build/serve.py ./serve.py

EXPOSE 8080
CMD ["python3", "/srv/web/serve.py"]
