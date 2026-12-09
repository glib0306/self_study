/* Bridge between Learning Explorer (Android) and face-api. Results go to window.LEFace (JavascriptInterface). */
(function () {
  var ready = null;
  function load() {
    if (ready) return ready;
    var f = window.faceapi;
    ready = Promise.resolve()
      .then(function () {
        return f.tf.setBackend('webgl').catch(function () { return f.tf.setBackend('cpu'); });
      })
      .then(function (ok) {
        if (ok === false) return f.tf.setBackend('cpu');
      })
      .then(function () { return f.tf.ready(); })
      .then(function () {
        return Promise.all([
          f.nets.tinyFaceDetector.loadFromUri('https://le.local/face/models'),
          f.nets.faceLandmark68Net.loadFromUri('https://le.local/face/models'),
          f.nets.faceRecognitionNet.loadFromUri('https://le.local/face/models')
        ]);
      });
    ready.catch(function () { ready = null; });
    return ready;
  }

  window.leInit = function () {
    load().then(function () { window.LEFace.onReady(window.faceapi.tf.getBackend()); }, function (e) { window.LEFace.onError('load', String(e && e.message || e)); });
  };

  /* Returns the faces in a JPEG data URL: [{descriptor, score, box}], left to right. */
  window.leDetect = function (id, dataUrl) {
    load()
      .then(function () {
        return new Promise(function (resolve, reject) {
          var img = new Image();
          img.onload = function () { resolve(img); };
          img.onerror = function () { reject(new Error('image')); };
          img.src = dataUrl;
        });
      })
      .then(function (img) {
        var f = window.faceapi;
        return f.detectAllFaces(img, new f.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 })).withFaceLandmarks().withFaceDescriptors().then(function (r) {
          return { width: img.width, faces: r };
        });
      })
      .then(function (out) {
        var faces = out.faces
          .sort(function (a, b) { return a.detection.box.x - b.detection.box.x; })
          .map(function (r) {
            return { descriptor: Array.prototype.slice.call(r.descriptor), score: r.detection.score, box: { x: r.detection.box.x, y: r.detection.box.y, width: r.detection.box.width, height: r.detection.box.height } };
          });
        window.LEFace.onResult(id, JSON.stringify({ width: out.width, faces: faces }));
      }, function (e) {
        window.LEFace.onError(String(id), String(e && e.message || e));
      });
  };
})();
