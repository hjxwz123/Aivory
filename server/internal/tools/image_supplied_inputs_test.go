package tools

import (
	"context"
	"errors"
	"strings"
	"testing"

	"aivory/server/internal/llm"
)

func TestSuppliedImageInputsFollowAttachmentRules(t *testing.T) {
	png := []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
	jpeg := []byte("\xff\xd8\xff\xe0\x00\x10JFIF\x00")
	webp := []byte("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00")
	tc := &llm.ToolContext{ImageInputData: []llm.ImageInput{{Data: png}, {Data: jpeg, MimeType: "image/png"}, {Data: webp}}}
	tool := &imageGenerateTool{}
	mimes := func(images []imageBytes) string {
		out := make([]string, len(images))
		for i, image := range images {
			out[i] = image.mime
		}
		return strings.Join(out, ",")
	}

	// Generation keeps every supplied image as a reference, in order, typed by its bytes.
	images, err := tool.resolveImageOperationInputs(context.Background(), tc, imgInput{Action: "generate", BaseImage: "none"}, 4)
	if err != nil || mimes(images) != "image/png,image/jpeg,image/webp" {
		t.Fatalf("generate images=%s err=%v", mimes(images), err)
	}
	// An edit puts the chosen base first and keeps the others as references.
	images, err = tool.resolveImageOperationInputs(context.Background(), tc, imgInput{Action: "edit", BaseImage: "current_attachment", BaseImageIndex: 2}, 4)
	if err != nil || mimes(images) != "image/jpeg,image/png,image/webp" {
		t.Fatalf("edit images=%s err=%v", mimes(images), err)
	}

	var userErr *llm.ToolUserError
	for name, check := range map[string]struct {
		in    imgInput
		limit int
		want  string
	}{
		"model limit":         {imgInput{Action: "generate", BaseImage: "none"}, 2, "at most 2 input image(s)"},
		"index out of range":  {imgInput{Action: "edit", BaseImage: "current_attachment", BaseImageIndex: 4}, 4, "one of the 3 supplied image(s)"},
		"no branch to edit":   {imgInput{Action: "edit", BaseImage: "previous_generation"}, 4, "edit base"},
		"ambiguous edit base": {imgInput{Action: "edit", BaseImage: "current_attachment"}, 4, "one of the 3 supplied image(s)"},
	} {
		_, err := tool.resolveImageOperationInputs(context.Background(), tc, check.in, check.limit)
		if !errors.As(err, &userErr) || !strings.Contains(err.Error(), check.want) {
			t.Fatalf("%s: err=%v", name, err)
		}
	}

	// A single supplied image is the edit base without an explicit index.
	single := &llm.ToolContext{ImageInputData: []llm.ImageInput{{Data: webp}}}
	if images, err := tool.resolveImageOperationInputs(context.Background(), single, imgInput{Action: "edit", BaseImage: "current_attachment"}, 1); err != nil || mimes(images) != "image/webp" {
		t.Fatalf("single edit images=%s err=%v", mimes(images), err)
	}
	broken := &llm.ToolContext{ImageInputData: []llm.ImageInput{{Data: []byte("not an image")}}}
	if _, err := tool.resolveImageOperationInputs(context.Background(), broken, imgInput{Action: "generate", BaseImage: "none"}, 4); !errors.As(err, &userErr) {
		t.Fatalf("broken input err=%v", err)
	}
}
