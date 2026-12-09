INSERT INTO streamer_widget_types (id, enabled, content)
VALUES ('sponsor', true, '{"defaults":{"width":600,"height":180,"fontSize":64,"speed":1,"opacity":0,"animation":"none","interval":0,"sound":false,"sponsor":{"imageSize":116,"textSize":64,"imageDuration":2,"textDuration":3,"lightIntensity":0.55}}}')
ON CONFLICT (id) DO NOTHING;
