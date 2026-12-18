#!/usr/bin/env bash
# ══════════════════════════════════════════════════════════════════════════════
# ledens/infra/setup-inmuebles-storage.sh
# Prepares Azure Blob Storage for the property-management admin panel
# (fotos, planos y documentos de «Gestión de inmuebles»). Idempotent.
#
#   • Two PRIVATE containers in the existing storage account:
#       inmuebles-publico   photos and public documents of published listings
#       inmuebles-privado   private documents (never reachable by a public URL)
#     Both stay private: the backend streams the files, so a draft or a private
#     document can never be fetched by guessing a blob address.
#   • «Storage Blob Data Contributor» for id-ledens-backend on each container
#   • INMUEBLES_BLOB_URL set on the Container App (rollback: --remove-env-vars)
#
# Needs no secrets: the backend authenticates with its managed identity.
# Run from Azure Cloud Shell (Bash) inside a clone of the repo, after
# deploy-new-subscription.sh and setup-database.sh:
#   bash ledens/infra/setup-inmuebles-storage.sh
# ══════════════════════════════════════════════════════════════════════════════
set -euo pipefail

log() { echo -e "\n\033[1;34m▶  $*\033[0m"; }
ok()  { echo -e "\033[1;32m✔  $*\033[0m"; }

SUBSCRIPTION="${SUBSCRIPTION:-$(az account show --query id -o tsv)}"
RESOURCE_GROUP="${RESOURCE_GROUP:-rg-ledens}"
SUFFIX="$(echo "$SUBSCRIPTION" | tr -d '-' | cut -c1-8)"
STORAGE_ACCOUNT="${STORAGE_ACCOUNT:-stledens${SUFFIX}}"
APP_NAME="${APP_NAME:-ledens-backend}"
IDENTITY="${IDENTITY:-id-ledens-backend}"
PUBLIC_CONTAINER="${INMUEBLES_PUBLIC_CONTAINER:-inmuebles-publico}"
PRIVATE_CONTAINER="${INMUEBLES_PRIVATE_CONTAINER:-inmuebles-privado}"

log "Containers privados en ${STORAGE_ACCOUNT}"
for c in "$PUBLIC_CONTAINER" "$PRIVATE_CONTAINER"; do
  az storage container create --account-name "$STORAGE_ACCOUNT" --name "$c" \
    --public-access off --auth-mode login --only-show-errors -o none
  ok "$c"
done

log "Permisos de ${IDENTITY} (Storage Blob Data Contributor)"
PRINCIPAL_ID="$(az identity show -g "$RESOURCE_GROUP" -n "$IDENTITY" --query principalId -o tsv)"
ACCOUNT_ID="$(az storage account show -g "$RESOURCE_GROUP" -n "$STORAGE_ACCOUNT" --query id -o tsv)"
for c in "$PUBLIC_CONTAINER" "$PRIVATE_CONTAINER"; do
  SCOPE="${ACCOUNT_ID}/blobServices/default/containers/${c}"
  EXISTING="$(az role assignment list --assignee "$PRINCIPAL_ID" --scope "$SCOPE" \
    --role "Storage Blob Data Contributor" --query "length(@)" -o tsv)"
  if [ "$EXISTING" = "0" ]; then
    az role assignment create --assignee-object-id "$PRINCIPAL_ID" --assignee-principal-type ServicePrincipal \
      --role "Storage Blob Data Contributor" --scope "$SCOPE" --only-show-errors -o none
    ok "rol asignado en $c"
  else
    ok "rol ya asignado en $c"
  fi
done

log "Variables del Container App"
BLOB_URL="https://${STORAGE_ACCOUNT}.blob.core.windows.net"
az containerapp update -g "$RESOURCE_GROUP" -n "$APP_NAME" \
  --set-env-vars "INMUEBLES_BLOB_URL=${BLOB_URL}" \
                 "INMUEBLES_PUBLIC_CONTAINER=${PUBLIC_CONTAINER}" \
                 "INMUEBLES_PRIVATE_CONTAINER=${PRIVATE_CONTAINER}" \
  --only-show-errors -o none
ok "INMUEBLES_BLOB_URL=${BLOB_URL}"

echo
echo "Listo. Los roles pueden tardar unos minutos en propagarse."
echo "Rollback: az containerapp update -g ${RESOURCE_GROUP} -n ${APP_NAME} --remove-env-vars INMUEBLES_BLOB_URL"
echo "(sin la variable las subidas del panel responden 503 salvo que exista OBRA_ARCHIVOS_BLOB_URL, que se usa de reserva)."
