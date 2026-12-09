package playeragent

import (
	"context"
	"errors"

	"github.com/cloudwego/eino/adk"
	"github.com/cloudwego/eino/components/model"
	"github.com/cloudwego/eino/schema"
)

// Generate adapts the configured provider without moving its credentials or HTTP
// trace recording into the game client. One invocation is one proposed action.
type Generate func(context.Context, []*schema.Message) (*schema.Message, error)

func (g Generate) Generate(ctx context.Context, input []*schema.Message, _ ...model.Option) (*schema.Message, error) {
	return g(ctx, input)
}
func (g Generate) Stream(context.Context, []*schema.Message, ...model.Option) (*schema.StreamReader[*schema.Message], error) {
	return nil, errors.New("game decisions use non-streaming JSON")
}

func Run(ctx context.Context, prompt, state string, generate Generate) (string, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	agent, err := adk.NewChatModelAgent(ctx, &adk.ChatModelAgentConfig{
		Name: "game_player", Description: "Choose one game action using observed feedback, current goal and memories.",
		Model: generate, MaxIterations: 1,
	})
	if err != nil {
		return "", err
	}
	runner := adk.NewRunner(ctx, adk.RunnerConfig{Agent: agent})
	// Explicit messages preserve literal braces in administrator-authored prompts.
	events := runner.Run(ctx, []*schema.Message{schema.SystemMessage(prompt), schema.UserMessage(state)})
	var answer string
	for {
		event, ok := events.Next()
		if !ok {
			break
		}
		if event.Err != nil {
			return "", event.Err
		}
		if event.Output != nil && event.Output.MessageOutput != nil {
			message, err := event.Output.MessageOutput.GetMessage()
			if err != nil {
				return "", err
			}
			if message != nil && message.Role == schema.Assistant {
				answer = message.Content
			}
		}
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if answer == "" {
		return "", errors.New("agent returned no decision")
	}
	return answer, nil
}
