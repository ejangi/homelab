<?php
declare(strict_types=1);
namespace OCA\PhotoVariants\Command;
use OCA\PhotoVariants\Service\VariantDetector;
use OCP\IUserManager;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputArgument;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Output\OutputInterface;
class DetectCommand extends Command {
    public function __construct(private VariantDetector $detector,private IUserManager $users) { parent::__construct(); }
    protected function configure(): void {
        $this->setName('photo-variants:detect')->setDescription('Index a bounded batch and suggest visual variants without changing files')
            ->addArgument('user',InputArgument::REQUIRED)->addOption('limit',null,InputOption::VALUE_REQUIRED,'Maximum files per batch',10)
            ->addOption('file-id',null,InputOption::VALUE_REQUIRED|InputOption::VALUE_IS_ARRAY,'Restrict to specific file IDs',[]);
    }
    protected function execute(InputInterface $input,OutputInterface $output): int {
        $user=$input->getArgument('user');
        if (!$this->users->userExists($user)) { throw new \InvalidArgumentException('Unknown user'); }
        \OC_Util::setupFS($user);
        $output->writeln(json_encode($this->detector->run($user,(int)$input->getOption('limit'),$input->getOption('file-id'))));
        return Command::SUCCESS;
    }
}
