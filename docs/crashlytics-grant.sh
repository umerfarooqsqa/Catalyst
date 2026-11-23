# Catalyst bug portal: give its Crashlytics reader read-only access to every app's Firebase project.
#
# Who runs it: the Owner of the Firebase projects (itsolutions.catalyst@gmail.com).
# Where: Google Cloud Shell (console.cloud.google.com, the >_ button at the top right), signed in as
# that Owner. Paste the whole thing and press Enter. It only ADDS one read-only role
# ("Firebase Crashlytics Viewer") for one service account; it changes nothing else.

SA="catalyst-crashlytics@akd-tick-next-generation.iam.gserviceaccount.com"
ROLE="roles/firebasecrashlytics.viewer"

for P in \
  akd-tick-next-generation ac-tick-next-generation ahcml-tick-nxg ahl-flutter-tick ahl-nxg-tick \
  ahl-tick-next-generation akdtrade azee-nxg-tick azee-stockify baba-nxg \
  eclear-tick-next-generation fdm-nxg-tick fir-crashlyticstesting-85de1 hmfs-nxg-tick \
  jsgcl-tick-next-generation kits-nxg mmk-tick-nxg mra-dtrade-nxg mra-wiqaya-nxg \
  nxg-ahletrade nxg-stockify nxgufsl rsl-go scs-tick-next-generation tradin-259aa \
  tradin-shariah-nxg yh-tick-nxg youngs-capital zlk-nxg
do
  if gcloud projects add-iam-policy-binding "$P" --member="serviceAccount:$SA" --role="$ROLE" \
       --condition=None --quiet > /dev/null 2>&1; then
    echo "OK      $P"
  else
    echo "FAILED  $P"
  fi
done
