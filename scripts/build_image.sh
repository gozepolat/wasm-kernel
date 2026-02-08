#!/bin/bash

. scripts/load_env.sh

echo "Building image: ${IMAGE_HOST}/${IMAGE_BASE}:${VERSION}"

# possible to pass --build-arg if Dockerfile needs it
# docker build \
#   --file docker_build/Dockerfile \
#   --build-arg GITHUB_XTRANSFORMERS_FORK_TOKEN="${GITHUB_XTRANSFORMERS_FORK_TOKEN}" \
#    -t "${IMAGE_HOST}/${IMAGE_BASE}:${VERSION}" -t "${IMAGE_HOST}/${IMAGE_BASE}:latest" .

docker build \
  --file docker_build/Dockerfile \
   -t "${IMAGE_HOST}/${IMAGE_BASE}:${VERSION}" -t "${IMAGE_HOST}/${IMAGE_BASE}:latest" .



docker push "${IMAGE_HOST}/${IMAGE_BASE}:${VERSION}"
docker push "${IMAGE_HOST}/${IMAGE_BASE}:latest"

DIGEST=$(docker inspect --format='{{index .RepoDigests 0}}' ${IMAGE_HOST}/${IMAGE_BASE}:${VERSION})
echo "Pushed image digest: ${DIGEST}"

sleep 1
 # clean up dangling images
DANGLING=$(docker image list | grep "$IMAGE_BASE" | grep none | awk '{print $3}')

if [ -z "$DANGLING" ]; then
  echo "No dangling images to remove"
else
  echo "Removing dangling images: $DANGLING"
  echo "$DANGLING" | xargs docker rmi
fi